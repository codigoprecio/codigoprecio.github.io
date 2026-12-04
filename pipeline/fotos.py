"""Fotos de los productos.

Busca la foto de cada código de barras en el catálogo web de Carrefour y, si no
está, en el de Jumbo (los dos usan VTEX y aceptan 50 códigos por consulta).
Guarda lo encontrado en un archivo de memoria para no volver a buscarlo, y
arma los archivos chicos que lee la app: datos/fotos/p<n>.json, repartidos con
el mismo cálculo de baldes que los precios.

Cada foto se guarda como "c814576" o "j937295": la letra es el súper y el número
es la imagen. La app arma la dirección de la miniatura con eso.

Uso: python3 -I pipeline/fotos.py <carpeta datos> <archivo memoria> [minutos máx]
"""
import glob
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

BALDES = 32
POR_CONSULTA = 50
HILOS = 4
TIENDAS = [("c", "https://www.carrefour.com.ar"), ("j", "https://www.jumbo.com.ar")]
FOTO = re.compile(r"/arquivos/ids/(\d+)")
NO_HAY = "-"


def balde(ean):
    return sum(ord(ch) for ch in ean) % BALDES


def consultar(base, eans):
    q = "&".join("fq=alternateIds_Ean:" + urllib.parse.quote(e) for e in eans)
    url = f"{base}/api/catalog_system/pub/products/search?{q}&_from=0&_to={POR_CONSULTA - 1}"
    # curl y no urllib: en la Mac el Python de sistema no reconoce los certificados.
    for intento in range(3):
        r = subprocess.run(["curl", "-s", "-f", "-m", "60", "-A", "Mozilla/5.0", url],
                           capture_output=True)
        if r.returncode == 0:
            try:
                return json.loads(r.stdout)
            except ValueError:
                pass
        time.sleep(3 * (intento + 1))
    return None


def fotos_de(letra, base, eans):
    datos = consultar(base, eans)
    if datos is None:
        return None
    buscados = set(eans)
    halladas = {}
    for prod in datos:
        for item in prod.get("items", []):
            codigos = {item.get("ean")} | {r.get("Value") for r in item.get("referenceId", []) or []}
            imgs = item.get("images") or []
            if not imgs:
                continue
            m = FOTO.search(imgs[0].get("imageUrl", ""))
            if not m:
                continue
            for c in codigos & buscados:
                halladas.setdefault(c, letra + m.group(1))
    return halladas


def main():
    datos, memoria = sys.argv[1], sys.argv[2]
    limite = time.time() + 60 * float(sys.argv[3] if len(sys.argv) > 3 else 45)

    eans = set()
    for f in glob.glob(os.path.join(datos, "zonas", "*", "indice.json")):
        with open(f, encoding="utf-8") as fh:
            for fila in json.load(fh)["productos"]:
                eans.add(fila[0])

    cache = {}
    if os.path.exists(memoria):
        with open(memoria, encoding="utf-8") as fh:
            cache = json.load(fh)

    # Primera pasada: Carrefour para todo lo nunca buscado; segunda: Jumbo para lo que Carrefour no tuvo.
    nuevos = sorted(e for e in eans if e not in cache)
    print(f"{len(eans)} productos, {len(eans) - len(nuevos)} ya buscados, {len(nuevos)} por buscar")

    def pasada(letra, base, lista):
        sin = []
        lotes = [lista[i:i + POR_CONSULTA] for i in range(0, len(lista), POR_CONSULTA)]
        hechos = 0
        with ThreadPoolExecutor(HILOS) as ex:
            futuros = []
            for lote in lotes:
                futuros.append((lote, ex.submit(lambda l=lote: fotos_de(letra, base, l) if time.time() < limite else None)))
            for lote, fu in futuros:
                r = fu.result()
                if r is None:
                    continue  # quedó sin consultar: se intenta en la próxima corrida
                hechos += 1
                for e in lote:
                    if e in r:
                        cache[e] = r[e]
                    else:
                        sin.append(e)
                if hechos % 100 == 0:
                    print(f"  {letra}: {hechos}/{len(lotes)} consultas")
        return sin

    (lc, bc), (lj, bj) = TIENDAS
    sin_c = pasada(lc, bc, nuevos)
    sin_j = pasada(lj, bj, sin_c)
    for e in sin_j:
        cache[e] = NO_HAY

    os.makedirs(os.path.dirname(memoria) or ".", exist_ok=True)
    with open(memoria, "w", encoding="utf-8") as fh:
        json.dump(cache, fh, separators=(",", ":"), sort_keys=True)

    salida = os.path.join(datos, "fotos")
    os.makedirs(salida, exist_ok=True)
    partes = [{} for _ in range(BALDES)]
    con = 0
    for e in eans:
        v = cache.get(e)
        if v and v != NO_HAY:
            partes[balde(e)][e] = v
            con += 1
    for n, p in enumerate(partes):
        with open(os.path.join(salida, f"p{n}.json"), "w", encoding="utf-8") as fh:
            json.dump(p, fh, separators=(",", ":"))
    print(f"Listo: {con} de {len(eans)} productos con foto ({100 * con // max(1, len(eans))}%)")


if __name__ == "__main__":
    main()
