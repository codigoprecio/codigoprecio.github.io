"""Código Precio: convierte los archivos de Precios Claros (SEPA) en archivos por zona para la app.

Uso:
    python3 -I pipeline/procesar.py <carpeta de salida> <carpeta de zips> [<otra carpeta de zips> ...]

Acepta las carpetas de SEPA (súper) y de SEPA Mayorista: cada zip de cadena trae comercio.csv,
sucursales.csv y productos.csv (separados por |). El país se divide en cuadros de CELDA grados
(~20 km). Por cada cuadro se escribe zonas/<id>/indice.json (para buscar) y zonas/<id>/p<n>.json
(el precio más bajo de cada cadena por producto en ese cuadro).
"""
import csv
import io
import json
import math
import os
import sqlite3
import sys
import time
import unicodedata
import zipfile
from collections import Counter, defaultdict

CELDA = 0.2
BALDES = 32  # el detalle de precios de cada zona se parte en tantos archivos

# no son comercios de comida: farmacias y estaciones de servicio
EXCLUIR = ("farmacity", "simplicity", "axion", "estacion lima", "ypf", "shell")


def excluida(nombre):
    n = nombre.lower()
    return any(x in n for x in EXCLUIR)


def balde(ean):
    """Mismo cálculo que en app.js: suma de los códigos de los caracteres."""
    return sum(ord(ch) for ch in ean) % BALDES

PROVINCIAS = {
    "AR-A": "Salta", "AR-B": "Buenos Aires", "AR-C": "CABA", "AR-D": "San Luis",
    "AR-E": "Entre Ríos", "AR-F": "La Rioja", "AR-G": "Santiago del Estero", "AR-H": "Chaco",
    "AR-J": "San Juan", "AR-K": "Catamarca", "AR-L": "La Pampa", "AR-M": "Mendoza",
    "AR-N": "Misiones", "AR-P": "Formosa", "AR-Q": "Neuquén", "AR-R": "Río Negro",
    "AR-S": "Santa Fe", "AR-T": "Tucumán", "AR-U": "Chubut", "AR-V": "Tierra del Fuego",
    "AR-W": "Corrientes", "AR-X": "Córdoba", "AR-Y": "Jujuy", "AR-Z": "Santa Cruz",
}


def celda(lat, lon):
    return f"{math.floor(lat / CELDA)}_{math.floor(lon / CELDA)}"


def num(s):
    try:
        v = float(str(s).replace(",", "."))
        return v if v > 0 else None
    except (TypeError, ValueError):
        return None


def limpio(s):
    return " ".join(str(s or "").split())


def entero(v):
    """5550.0 -> 5550 (ocupa menos en el archivo); deja los centavos si los hay."""
    v = round(v, 2)
    return int(v) if v == int(v) else v


def num_signo(s):
    try:
        return float(str(s).replace(",", "."))
    except (TypeError, ValueError):
        return None


def sin_tildes(s):
    t = unicodedata.normalize("NFD", limpio(s).lower())
    return "".join(ch for ch in t if unicodedata.category(ch) != "Mn" and ch.isalnum())


def direccion(calle, numero):
    # algunas cadenas ya ponen el número dentro de la calle ("San Juan 3330" + "3330")
    calle, numero = limpio(calle), limpio(numero)
    if numero and calle.split()[-1:] == [numero]:
        numero = ""
    return titulo(f"{calle} {numero}".strip())


def acentos(s):
    return sum(1 for ch in unicodedata.normalize("NFD", s) if unicodedata.category(ch) == "Mn")


def titulo(s):
    s = limpio(s)
    letras = [ch for ch in s if ch.isalpha()]
    mayus = sum(ch.isupper() for ch in letras)
    # todo (o casi todo) en mayúsculas, o todo en minúsculas: pasarlo a "Así"
    if letras and (mayus / len(letras) > 0.7 or mayus == 0):
        return s.title()
    return s


UNIDADES = {"grm": "g", "gr": "g", "grs": "g", "kgm": "kg", "kg": "kg", "kgs": "kg", "ltr": "L", "lt": "L",
            "lts": "L", "cmq": "ml", "cc": "ml", "ml": "ml", "mlt": "ml", "unid": "u", "un": "u", "uni": "u"}


# palabras de envase que usan las cadenas en sus sistemas y no le dicen nada a la gente
ENVASES = {"bot", "bot.", "paq", "paq.", "pet", "bsa", "bsa.", "sch", "sch.", "lat", "lat.", "cja", "cja.", "bdj",
           "pou", "doy", "dp", "dpk", "env", "env.", "fco", "fco.", "pot", "pot.", "tbo", "bl", "est", "est.",
           "x", "c/u", "lv", "brik", "tpk", "bidon", "sachet", "vit", "vitam"}


def descripcion(s):
    """'LECHE ENTERA LA SERENISIMA LV VIT A/C/D BOT 1 LTR' -> 'Leche Entera La Serenisima A/C/D 1 L'."""
    palabras = titulo(s).split(" ")
    palabras = [UNIDADES.get(p.lower(), p) for p in palabras if p.lower() not in ENVASES]
    return " ".join(palabras)


def leer_csv(z, nombre):
    with z.open(nombre) as f:
        texto = io.TextIOWrapper(f, encoding="utf-8-sig", errors="replace", newline="")
        lector = csv.DictReader(texto, delimiter="|", quoting=csv.QUOTE_NONE)
        lector.fieldnames = [limpio(c).lower() for c in (lector.fieldnames or [])]
        for fila in lector:
            # la última línea trae "Ultima actualizacion: ..." y no es un dato
            primero = str(next(iter(fila.values()), "") or "")
            if primero and not primero.startswith("Ultima"):
                yield fila


def procesar_cadena(ruta, db, sucursales_global):
    try:
        z = zipfile.ZipFile(ruta)
        nombres = z.namelist()
    except zipfile.BadZipFile:
        print(f"  salteo {os.path.basename(ruta)}: zip roto")
        return 0
    if not {"comercio.csv", "sucursales.csv", "productos.csv"} <= set(nombres):
        print(f"  salteo {os.path.basename(ruta)}: faltan archivos")
        return 0

    banderas = {}
    for c in leer_csv(z, "comercio.csv"):
        if not c.get("id_comercio") or not c.get("id_bandera"):
            continue
        clave = f"{c['id_comercio']}-{c['id_bandera']}"
        banderas[clave] = titulo(c.get("comercio_bandera_nombre")) or titulo(c.get("comercio_razon_social"))

    sucs = {}
    for s in leer_csv(z, "sucursales.csv"):
        try:
            lat, lon = float(s["sucursales_latitud"]), float(s["sucursales_longitud"])
        except (TypeError, ValueError, KeyError):
            # algunas cadenas (Makro) no mandan la longitud: se toma la de otro comercio
            # de la misma ciudad (o provincia) con la latitud más parecida
            lat, lon = num_signo(s.get("sucursales_latitud")), None
            if lat is None:
                continue
            prov = PROVINCIAS.get(limpio(s.get("sucursales_provincia")), "")
            loc = sin_tildes(s.get("sucursales_localidad"))
            candidatos = [x for x in sucursales_global.values() if x["provincia"] == prov]
            misma = [x for x in candidatos if sin_tildes(x["localidad"]) == loc]
            elegidos = misma or candidatos
            if not elegidos:
                continue
            cercano = min(elegidos, key=lambda x: abs(x["lat"] - lat))
            if abs(cercano["lat"] - lat) > 0.5:
                continue
            lon = cercano["lon"]
        # descartar coordenadas fuera de Argentina
        if not (-56 < lat < -21 and -74 < lon < -53):
            continue
        cad = f"{s['id_comercio']}-{s['id_bandera']}"
        sid = f"{cad}-{s['id_sucursal']}"
        if excluida(banderas.get(cad, "")) or limpio(s.get("sucursales_tipo")).lower() == "web":
            continue
        info = {
            "cadena": cad,
            "nombre": titulo(s.get("sucursales_nombre")),
            "tipo": limpio(s.get("sucursales_tipo")),
            "dir": direccion(s.get("sucursales_calle"), s.get("sucursales_numero")),
            "localidad": titulo(s.get("sucursales_localidad")),
            "provincia": PROVINCIAS.get(limpio(s.get("sucursales_provincia")), limpio(s.get("sucursales_provincia"))),
            "lat": round(lat, 5), "lon": round(lon, 5),
            "celda": celda(lat, lon),
        }
        sucs[sid] = info
        sucursales_global[sid] = info

    # mejor precio por (celda, producto, cadena)
    mejor = {}
    descripciones = {}
    filas = 0
    for p in leer_csv(z, "productos.csv"):
        filas += 1
        cad = f"{p['id_comercio']}-{p['id_bandera']}"
        sid = f"{cad}-{p['id_sucursal']}"
        suc = sucs.get(sid)
        if not suc:
            continue
        ean = limpio(p.get("id_producto")).lstrip("0") or "0"
        mayorista = "precio_unitario_bulto_por_unidad_venta_con_iva" in p
        if mayorista:
            # SEPA mayorista: precio por unidad comprando el bulto, y cuántas unidades trae el bulto
            precio = num(p.get("precio_unitario_bulto_por_unidad_venta_con_iva"))
            promo = num(p.get("productos_precio_unitario_con_iva_promo1"))
            bulto = max(1, int(num(p.get("unidad_venta")) or 1))
        else:
            precio = num(p.get("productos_precio_lista"))
            promo = num(p.get("productos_precio_unitario_promo1"))
            bulto = 0
        if not ean or ean == "0" or not precio:
            continue
        leyenda = limpio(p.get("productos_leyenda_promo1"))
        if promo and promo >= precio:
            promo, leyenda = None, ""
        efectivo = promo or precio
        k = (suc["celda"], ean, cad)
        actual = mejor.get(k)
        if actual is None or efectivo < actual[0]:
            mejor[k] = (efectivo, precio, promo, leyenda, sid, bulto)
        if mayorista:
            if ean not in descripciones:
                marca = titulo(p.get("productos_marca"))
                descripciones[ean] = (descripcion(p.get("productos_descripcion")),
                                      "" if marca.lower() == "sin marca" else marca,
                                      "", "", None, "", None, precio)
            continue
        if ean not in descripciones:
            descripciones[ean] = (
                descripcion(p.get("productos_descripcion")),
                titulo(p.get("productos_marca")),
                limpio(p.get("productos_cantidad_presentacion")),
                limpio(p.get("productos_unidad_medida_presentacion")).lower(),
                num(p.get("productos_cantidad_referencia")),
                limpio(p.get("productos_unidad_medida_referencia")).lower(),
                num(p.get("productos_precio_referencia")),
                precio,
            )

    db.executemany(
        "INSERT INTO precios VALUES (?,?,?,?,?,?,?,?,?)",
        ((c, e, cad, v[0], v[1], v[2], v[3], v[4], v[5]) for (c, e, cad), v in mejor.items()),
    )
    db.executemany(
        "INSERT INTO productos VALUES (?,?,?,?,?,?,?,?,?)",
        ((e, *d) for e, d in descripciones.items()),
    )
    db.executemany("INSERT OR REPLACE INTO cadenas VALUES (?,?)", banderas.items())
    db.commit()
    nombre = ", ".join(sorted(set(banderas.values())))
    print(f"  {nombre}: {len(sucs)} sucursales, {filas:,} precios -> {len(mejor):,} por zona")
    return filas


def mediana(xs):
    xs = sorted(xs)
    n = len(xs)
    return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2


def fuera_de_rango(precio, otros):
    """Un precio que es menos de un tercio o más del triple de lo que cobran los demás está mal cargado."""
    if len(otros) < 2:
        return False
    m = mediana(otros)
    return precio < m / 3 or precio > m * 3


def cadenas_con_precios_rotos(db, nombres):
    """Compara cada cadena contra las demás en los mismos productos y zonas.
    Si en general cobra menos de la mitad o más del doble, sus datos de hoy están mal."""
    razones = defaultdict(list)
    grupo, clave = [], None
    for celda_, ean, cad, ef in db.execute("SELECT celda, ean, cadena, efectivo FROM precios ORDER BY celda, ean"):
        if (celda_, ean) != clave:
            if len(grupo) >= 3:
                for i, (c, p) in enumerate(grupo):
                    if len(razones[c]) < 50000:
                        razones[c].append(p / mediana([q for j, (_, q) in enumerate(grupo) if j != i]))
            grupo, clave = [], (celda_, ean)
        grupo.append((cad, ef))
    rotas = set()
    for c, rs in razones.items():
        if len(rs) >= 200:
            m = mediana(rs)
            locos = sum(1 for r in rs if r < 1 / 3 or r > 3) / len(rs)
            print(f"  {nombres.get(c, c)}: {m:.2f} veces lo de los demás, {locos:.1%} imposibles ({len(rs)} comparados)")
            # las cadenas sanas no pasan del 0,5% de precios imposibles
            if m < 0.5 or m > 2 or locos > 0.05:
                rotas.add(c)
                print(f"  dejo afuera {nombres.get(c, c)}: cobra en general {m:.2f} veces lo de los demás "
                      f"y {locos:.0%} de sus precios son imposibles (datos mal cargados)")
    return rotas


def factor_referencia(cant, unidad):
    """Cuántas unidades de referencia (kg o litro) trae el envase."""
    try:
        c = float(str(cant).replace(",", "."))
    except ValueError:
        return None
    u = unidad.lower()
    if u in ("grm", "gr", "g"):
        return c / 1000, "kg"
    if u in ("kgm", "kg"):
        return c, "kg"
    if u in ("cmq", "ml", "cc"):
        return c / 1000, "L"
    if u in ("ltr", "lt", "l"):
        return c, "L"
    return None


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    args = sys.argv[1:]
    # --solo-hoy: no escribe las zonas, solo hoy.json (para armar la historia de días pasados)
    solo_hoy = "--solo-hoy" in args
    args = [a for a in args if a != "--solo-hoy"]
    salida, entradas = args[0], args[1:]
    t0 = time.time()
    os.makedirs(os.path.join(salida, "zonas"), exist_ok=True)
    db_path = os.path.join(salida, "trabajo.sqlite")
    if os.path.exists(db_path):
        os.remove(db_path)
    db = sqlite3.connect(db_path)
    db.executescript(
        """
        PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
        CREATE TABLE precios (celda TEXT, ean TEXT, cadena TEXT, efectivo REAL, lista REAL, promo REAL, leyenda TEXT, sucursal TEXT, bulto INTEGER);
        CREATE TABLE productos (ean TEXT, descripcion TEXT, marca TEXT, cant TEXT, unidad TEXT, cant_ref REAL, unidad_ref TEXT, precio_ref REAL, precio REAL);
        CREATE TABLE cadenas (id TEXT PRIMARY KEY, nombre TEXT);
        """
    )
    sucursales = {}
    zips = [os.path.join(e, f) for e in entradas for f in sorted(os.listdir(e)) if f.endswith(".zip")]
    print(f"Procesando {len(zips)} archivos de cadenas…")
    for f in zips:
        procesar_cadena(f, db, sucursales)

    print("Armando productos…")
    db.execute("CREATE INDEX ix_p ON precios(celda)")
    prods = {}
    por_ean = defaultdict(list)
    for row in db.execute("SELECT * FROM productos"):
        por_ean[row[0]].append(row[1:])
    for ean, variantes in por_ean.items():
        # los súper describen mejor el producto que los mayoristas (traen envase y medida)
        minoristas = [v for v in variantes if v[2]] or variantes
        # preferir la descripción que dice el tamaño ("1,5 L"): sin eso no se distinguen los envases
        con_tamano = [v for v in minoristas if any(ch.isdigit() for ch in v[0])]
        desc = Counter(v[0] for v in (con_tamano or minoristas)).most_common(1)[0][0]
        marca = Counter(v[1] for v in minoristas if v[1]).most_common(1)
        marca = marca[0][0] if marca else ""
        v = minoristas[0]
        ref = factor_referencia(v[2], v[3]) if v[2] else None
        if not con_tamano and v[2]:
            desc = f"{desc} {limpio(v[2]).replace('.', ',')} {UNIDADES.get(v[3], v[3])}".strip()
        prods[ean] = {"d": desc, "m": marca, "ref": ref}
    cadenas = dict(db.execute("SELECT id, nombre FROM cadenas"))

    print("Controlando precios mal cargados…")
    rotas = cadenas_con_precios_rotos(db, cadenas)
    if rotas:
        db.executemany("DELETE FROM precios WHERE cadena=?", [(c,) for c in rotas])
        db.commit()
    descartados = 0
    actualizado = os.environ.get("FECHA") or time.strftime("%Y-%m-%d")

    # Precio de lista de cada producto en cada cadena de súper (la mediana entre zonas):
    # es lo que se guarda día a día para ver qué subió y qué bajó.
    print("Armando precios del día por cadena…")
    por_par = defaultdict(list)
    for ean, cad, li in db.execute("SELECT ean, cadena, lista FROM precios WHERE bulto=0 AND lista>0"):
        por_par[(ean, cad)].append(li)
    hoy = defaultdict(dict)
    for (ean, cad), xs in por_par.items():
        hoy[ean][cad] = int(round(mediana(xs)))
    with open(os.path.join(salida, "hoy.json"), "w", encoding="utf-8") as f:
        json.dump({"fecha": actualizado, "cadenas": cadenas,
                   "productos": {e: [prods[e]["d"], prods[e]["m"]] for e in hoy if e in prods},
                   "precios": hoy}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  {len(por_par):,} precios de {len(hoy):,} productos")
    if solo_hoy:
        db.close()
        os.remove(db_path)
        return

    print("Escribiendo zonas…")
    celdas = [r[0] for r in db.execute("SELECT DISTINCT celda FROM precios")]
    # la misma ciudad escrita de varias formas ("Cordoba" y "Córdoba"): usar la que tiene tildes
    formas = defaultdict(Counter)
    for s in sucursales.values():
        formas[(sin_tildes(s["localidad"]), s["provincia"])][s["localidad"]] += 1
    mejor_forma = {k: (k[1] if k[0] == sin_tildes(k[1]) else max(c, key=lambda f: (acentos(f), c[f])))
                   for k, c in formas.items()}
    for s in sucursales.values():
        s["localidad"] = mejor_forma[(sin_tildes(s["localidad"]), s["provincia"])]
    suc_por_celda = defaultdict(dict)
    for sid, s in sucursales.items():
        suc_por_celda[s["celda"]][sid] = s
    indice = []
    total_bytes = 0
    for c in celdas:
        filas = db.execute(
            "SELECT ean, cadena, efectivo, lista, promo, leyenda, sucursal, bulto FROM precios WHERE celda=? ORDER BY ean",
            (c,),
        ).fetchall()
        por_prod = defaultdict(list)
        usadas = set()
        cads = set()
        mayoristas = set()
        for ean, cad, ef, li, pr, ley, sid, bulto in filas:
            # oferta compacta: [cadena, precio, n° de sucursal] y, si hace falta,
            # [.., bulto (0 = súper), precio de lista, leyenda de la promo]
            o = [cad, entero(ef), sid[len(cad) + 1:]]
            if pr:
                o += [bulto or 0, entero(li), ley]
            elif bulto:
                o.append(bulto)
            if bulto:
                mayoristas.add(cad)
            por_prod[ean].append(o)
            usadas.add(sid)
            cads.add(cad)
        productos = []
        baldes = defaultdict(dict)
        for ean, ofertas in por_prod.items():
            p = prods.get(ean, {"d": ean, "m": "", "ref": None})
            if len(ofertas) >= 3:
                buenas = [o for i, o in enumerate(ofertas)
                          if not fuera_de_rango(o[1], [x[1] for j, x in enumerate(ofertas) if j != i])]
                descartados += len(ofertas) - len(buenas)
                ofertas = buenas or ofertas
            ofertas.sort(key=lambda o: o[1])
            ref = p["ref"]
            # se compra por unidad: súper, o mayorista que vende suelto
            sueltas = [o[1] for o in ofertas if len(o) < 4 or o[3] <= 1]
            bultos = sorted((o[1], o[3]) for o in ofertas if len(o) >= 4 and o[3] > 1)
            # índice liviano: código, nombre, marca, más barato suelto, más caro suelto, cuántas cadenas,
            # envase, más barato comprando por bulto (precio por unidad), unidades de ese bulto
            productos.append([ean, p["d"], p["m"],
                              min(sueltas) if sueltas else None, max(sueltas) if sueltas else None,
                              len(ofertas), [round(ref[0], 4), ref[1]] if ref else None,
                              bultos[0][0] if bultos else None, bultos[0][1] if bultos else None])
            baldes[balde(ean)][ean] = ofertas
        # los que están en más cadenas primero
        productos.sort(key=lambda x: -x[5])
        sucs = {
            sid: [s["nombre"], s["dir"], s["localidad"], s["lat"], s["lon"]]
            for sid, s in suc_por_celda[c].items()
            if sid in usadas
        }
        carpeta = os.path.join(salida, "zonas", c)
        os.makedirs(carpeta, exist_ok=True)
        indice_zona = {
            "zona": c,
            "actualizado": actualizado,
            "baldes": BALDES,
            "cadenas": {k: cadenas.get(k, k) for k in sorted(cads)},
            "mayoristas": sorted(mayoristas),
            "sucursales": sucs,
            "productos": productos,
        }
        for nombre, datos in [("indice", indice_zona)] + [(f"p{b}", v) for b, v in baldes.items()]:
            texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
            with open(os.path.join(carpeta, f"{nombre}.json"), "w", encoding="utf-8") as f:
                f.write(texto)
            total_bytes += len(texto.encode())
        lista = list(suc_por_celda[c].values())
        localidades = Counter((s["localidad"], s["provincia"]) for s in lista)
        (loc, prov), _ = localidades.most_common(1)[0]
        indice.append({
            "id": c,
            "nombre": f"{loc}, {prov}" if loc else prov,
            "otras": [f"{l}" for (l, _p), _n in localidades.most_common(8)[1:] if l and l != loc],
            "lat": round(sum(s["lat"] for s in lista) / len(lista), 4),
            "lon": round(sum(s["lon"] for s in lista) / len(lista), 4),
            "sucursales": len(sucs),
            "cadenas": len(cads),
            "productos": len(productos),
        })
    indice.sort(key=lambda z: -z["sucursales"])
    with open(os.path.join(salida, "zonas.json"), "w", encoding="utf-8") as f:
        json.dump({"actualizado": actualizado, "celda": CELDA, "zonas": indice}, f, ensure_ascii=False, separators=(",", ":"))
    db.close()
    os.remove(db_path)
    print(f"Descartados {descartados:,} precios sueltos fuera de rango")
    print(f"Listo: {len(indice)} zonas, {total_bytes / 1e6:.0f} MB en total, {time.time() - t0:.0f} s")


if __name__ == "__main__":
    main()
