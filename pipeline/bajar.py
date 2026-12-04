"""Código Precio: baja el último archivo de Precios Claros (súper) y de SEPA Mayorista.

Uso:
    python3 -I pipeline/bajar.py <carpeta de trabajo> [n]

n: 0 (o nada) es el archivo más nuevo; 1 el del día anterior, y así hasta 6
(el gobierno deja publicados los últimos 7 días). Con n > 0 baja solo el de súper:
sirve para armar la historia de precios de los días pasados.

Deja los zip de cada cadena en <carpeta>/sepa y <carpeta>/mayorista, listos para procesar.py.
El servidor del gobierno es lento, corta seguido y no deja retomar una descarga:
se reintenta varias veces y, si nunca baja entero, se usa la mejor parte bajada
(el archivo es un paquete con un zip por cadena: las cadenas completas sirven igual).
"""
import json
import os
import shutil
import subprocess
import sys
import time
import zipfile

API = "https://datos.produccion.gob.ar/api/3/action/package_show?id="
DATASETS = {"sepa": "sepa-precios", "mayorista": "precios-claros-sepa-mayoristas"}
DIAS = ("lunes", "martes", "miércoles", "miercoles", "jueves", "viernes", "sábado", "sabado", "domingo")
INTENTOS = int(os.environ.get("INTENTOS", "6"))
AGENTE = "codigo-precio/1.0 (comparador de precios)"


def ultimo_recurso(dataset, n=0):
    """El recurso de día de la semana actualizado más recientemente (o el n-ésimo hacia atrás)."""
    for intento in range(5):
        try:
            r = subprocess.run(["curl", "-sSL", "--max-time", "90", "-A", AGENTE, API + dataset],
                               capture_output=True, text=True, check=True)
            datos = json.loads(r.stdout)["result"]
            break
        except Exception as e:  # noqa: BLE001
            print(f"  no pude leer el catálogo ({e}), reintento…")
            time.sleep(20 * (intento + 1))
    else:
        raise SystemExit(f"No se pudo leer el catálogo de {dataset}")
    dias = [r for r in datos["resources"] if r["name"].strip().lower() in DIAS and r["url"].endswith(".zip")]
    dias.sort(key=lambda r: r.get("last_modified") or r.get("created") or "", reverse=True)
    r = dias[n]
    return r["url"], int(r.get("size") or 0), r.get("last_modified")


def bajar(url, destino, tamano):
    mejor = 0
    for intento in range(1, INTENTOS + 1):
        parcial = destino + ".parte"
        # curl: corta si pasa 2 minutos casi sin bajar nada, y como mucho 40 minutos por intento
        r = subprocess.run(["curl", "-sSL", "-A", AGENTE, "--connect-timeout", "60",
                            "--speed-limit", "20000", "--speed-time", "120", "--max-time", "2400",
                            "-o", parcial, url], capture_output=True, text=True)
        bajado = os.path.getsize(parcial) if os.path.exists(parcial) else 0
        if r.returncode:
            print(f"  intento {intento}: se cortó en {bajado / 1e6:.0f} MB ({r.stderr.strip()})")
        else:
            print(f"  intento {intento}: {bajado / 1e6:.0f} MB")
        if zipfile.is_zipfile(parcial) and (not tamano or bajado >= tamano):
            os.replace(parcial, destino)
            return True
        if bajado > mejor:
            mejor = bajado
            os.replace(parcial, destino)  # guardar la mejor parte por si nunca baja entero
        time.sleep(15 * intento)
    print(f"  no bajó entero: uso la parte más grande ({mejor / 1e6:.0f} MB)")
    return False


def extraer(zip_grande, carpeta):
    """Saca los zip de cada cadena. Con bsdtar se puede leer un zip cortado."""
    tmp = carpeta + ".tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp)
    subprocess.run(["bsdtar", "-xf", zip_grande, "-C", tmp], check=False,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.makedirs(carpeta, exist_ok=True)
    buenas = 0
    for raiz, _, archivos in os.walk(tmp):
        for a in archivos:
            ruta = os.path.join(raiz, a)
            if a.endswith(".zip") and zipfile.is_zipfile(ruta):
                try:
                    with zipfile.ZipFile(ruta) as z:
                        if z.testzip() is None:
                            shutil.move(ruta, os.path.join(carpeta, a))
                            buenas += 1
                            continue
                except zipfile.BadZipFile:
                    pass
            print(f"  descarto {a}: incompleto")
    shutil.rmtree(tmp, ignore_errors=True)
    return buenas


def main():
    if len(sys.argv) not in (2, 3):
        print(__doc__)
        sys.exit(1)
    trabajo = sys.argv[1]
    n = int(sys.argv[2]) if len(sys.argv) == 3 else 0
    os.makedirs(trabajo, exist_ok=True)
    resumen = {}
    for nombre, dataset in DATASETS.items():
        if n and nombre != "sepa":
            continue
        url, tamano, fecha = ultimo_recurso(dataset, n)
        print(f"{nombre}: archivo del {fecha} ({tamano / 1e6:.0f} MB)")
        destino = os.path.join(trabajo, f"{nombre}.zip")
        entero = bajar(url, destino, tamano)
        cadenas = extraer(destino, os.path.join(trabajo, nombre))
        print(f"  {cadenas} archivos de cadenas listos")
        resumen[nombre] = {"fecha": fecha, "entero": entero, "cadenas": cadenas}
        os.remove(destino)
    with open(os.path.join(trabajo, "resumen.json"), "w") as f:
        json.dump(resumen, f, ensure_ascii=False, indent=1)
    if not resumen["sepa"]["cadenas"]:
        raise SystemExit("No se pudo bajar ninguna cadena de súper: no se publica nada hoy.")


if __name__ == "__main__":
    main()
