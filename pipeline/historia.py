"""Historia de precios: suma los precios del día y arma lo que leen los avisos.

Uso: python3 -I pipeline/historia.py <hoy.json> <carpeta historia> [<carpeta datos del sitio>]

<carpeta historia> es la memoria que se guarda de un día para el otro (la rama "historia"
del repositorio). Por cada producto y cadena se guardan solo los días en que el precio
cambió: {código: {cadena: [[día, precio], ...]}}, con el día contado desde el 1/1/2026.
Se guardan los últimos DIAS_GUARDADOS días.

Con <carpeta datos del sitio> también escribe:
  historia/p<n>.json   la misma historia, para el gráfico de cada producto
  movimientos.json     lo que más subió y bajó en la última semana, por cadena
"""
import datetime
import json
import os
import shutil
import sys

BALDES = 32
DIAS_GUARDADOS = 120
SEMANA = 7
CERO = datetime.date(2026, 1, 1)
MIN_CAMBIO = 0.03          # menos de 3% no es noticia
MAX_MOVIMIENTOS = 8000


def balde(ean):
    return sum(ord(ch) for ch in ean) % BALDES


def dia_de(fecha):
    return (datetime.date.fromisoformat(fecha[:10]) - CERO).days


def fecha_de(dia):
    return (CERO + datetime.timedelta(days=dia)).isoformat()


def precio_en(serie, dia):
    """Precio vigente ese día (el último cambio en o antes de ese día)."""
    p = None
    for d, v in serie:
        if d > dia:
            break
        p = v
    return p


def leer(carpeta):
    h = {}
    for n in range(BALDES):
        ruta = os.path.join(carpeta, f"p{n}.json")
        if os.path.exists(ruta):
            with open(ruta, encoding="utf-8") as f:
                h.update(json.load(f))
    meta = {"dias": [], "cadenas": {}}
    ruta = os.path.join(carpeta, "meta.json")
    if os.path.exists(ruta):
        with open(ruta, encoding="utf-8") as f:
            meta = json.load(f)
    return h, meta


def escribir(carpeta, h, meta):
    os.makedirs(carpeta, exist_ok=True)
    partes = [{} for _ in range(BALDES)]
    for ean, cads in h.items():
        partes[balde(ean)][ean] = cads
    for n, p in enumerate(partes):
        with open(os.path.join(carpeta, f"p{n}.json"), "w", encoding="utf-8") as f:
            json.dump(p, f, separators=(",", ":"), sort_keys=True)
    with open(os.path.join(carpeta, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"))


def sumar_dia(h, hoy, dia):
    cambios = 0
    for ean, cads in hoy["precios"].items():
        hp = h.setdefault(ean, {})
        for cad, precio in cads.items():
            serie = hp.setdefault(cad, [])
            if serie and serie[-1][0] > dia:
                # día viejo cargado tarde: se inserta en su lugar
                serie.append([dia, precio])
                serie.sort(key=lambda x: x[0])
                limpia = []
                for d, v in serie:
                    if limpia and limpia[-1][0] == d:
                        limpia[-1][1] = v
                    elif not limpia or limpia[-1][1] != v:
                        limpia.append([d, v])
                hp[cad] = limpia
                continue
            if serie and serie[-1][0] == dia:
                serie[-1][1] = precio
            elif not serie or serie[-1][1] != precio:
                if serie:
                    cambios += 1
                serie.append([dia, precio])
    return cambios


def recortar(h, hasta):
    corte = hasta - DIAS_GUARDADOS
    for ean in list(h):
        for cad in list(h[ean]):
            s = h[ean][cad]
            viejos = [x for x in s if x[0] < corte]
            nuevos = [x for x in s if x[0] >= corte]
            # el último precio de antes del corte sigue valiendo: se corre al día del corte
            if viejos and (not nuevos or nuevos[0][0] > corte):
                nuevos.insert(0, [corte, viejos[-1][1]])
            if nuevos:
                h[ean][cad] = nuevos
            else:
                del h[ean][cad]
        if not h[ean]:
            del h[ean]


def movimientos(h, meta, hoy, dia):
    """Lo que cambió entre hace una semana (o el primer día guardado) y hoy."""
    dias = sorted(dia_de(d) for d in meta["dias"])
    antes = [d for d in dias if d <= dia - SEMANA]
    desde = antes[-1] if antes else (dias[0] if dias else dia)
    lista = []
    if desde < dia:
        for ean, cads in hoy["precios"].items():
            cuantas = len(cads)
            for cad, ahora in cads.items():
                serie = h.get(ean, {}).get(cad)
                if not serie:
                    continue
                antes_p = precio_en(serie, desde)
                if not antes_p or antes_p == ahora:
                    continue
                cambio = (ahora - antes_p) / antes_p
                if abs(cambio) < MIN_CAMBIO or abs(cambio) > 0.6:   # más de 60% suele ser error de carga
                    continue
                # el día en que cambió
                cuando = max(d for d, _ in serie if d <= dia)
                lista.append((cuantas, abs(cambio), [ean, cad, antes_p, ahora, cuando]))
    lista.sort(key=lambda x: (-x[0], -x[1]))
    lista = [x[2] for x in lista[:MAX_MOVIMIENTOS]]
    eans = {m[0] for m in lista}
    return {
        "fecha": fecha_de(dia),
        "desde": fecha_de(desde),
        "dias": len(dias),
        "cadenas": {c: n for c, n in meta["cadenas"].items() if any(m[1] == c for m in lista)},
        "productos": {e: hoy["productos"].get(e, [e, ""]) for e in eans},
        "mov": lista,
    }


def main():
    if len(sys.argv) not in (3, 4):
        print(__doc__)
        sys.exit(1)
    with open(sys.argv[1], encoding="utf-8") as f:
        hoy = json.load(f)
    carpeta = sys.argv[2]
    h, meta = leer(carpeta)
    dia = dia_de(hoy["fecha"])
    cambios = sumar_dia(h, hoy, dia)
    if hoy["fecha"] not in meta["dias"]:
        meta["dias"].append(hoy["fecha"])
    meta["dias"] = sorted(d for d in meta["dias"] if dia_de(d) >= dia - DIAS_GUARDADOS)
    meta["cadenas"].update(hoy.get("cadenas", {}))
    ultimo = max(dia_de(d) for d in meta["dias"])
    recortar(h, ultimo)
    escribir(carpeta, h, meta)
    print(f"Historia: {len(meta['dias'])} días guardados, {cambios:,} cambios de precio el {hoy['fecha']}")

    if len(sys.argv) == 4:
        sitio = sys.argv[3]
        dest = os.path.join(sitio, "historia")
        shutil.rmtree(dest, ignore_errors=True)
        shutil.copytree(carpeta, dest, ignore=shutil.ignore_patterns(".git", "meta.json"))
        mov = movimientos(h, meta, hoy, ultimo)
        with open(os.path.join(sitio, "movimientos.json"), "w", encoding="utf-8") as f:
            json.dump(mov, f, ensure_ascii=False, separators=(",", ":"))
        print(f"Movimientos desde el {mov['desde']}: {len(mov['mov']):,}")


if __name__ == "__main__":
    main()
