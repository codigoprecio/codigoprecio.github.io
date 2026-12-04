# Código Precio

App que compara precios de comida (súper de todo el país) para gente común y gastronómicos.

## Partes

- `pipeline/procesar.py`: toma los zip de Precios Claros (SEPA) y arma `app/datos/`:
  - `zonas.json`: lista de zonas (cuadros de ~20 km) con nombre, centro y cuántas sucursales tienen.
  - `zonas/<zona>/indice.json`: productos de la zona con precio más bajo y más alto (para buscar).
  - `zonas/<zona>/p<n>.json`: precio de cada cadena por producto (se baja al abrir un producto).
- `app/`: la app web (index.html, estilos.css, app.js). Sin servidor propio: lee los archivos de `datos/`.
- `datos/sepa/`: los archivos bajados del gobierno (no se publican).

## Actualizar precios

1. Bajar el zip del día de https://datos.produccion.gob.ar/dataset/sepa-precios (unos 330 MB; el servidor es lento y corta).
2. Descomprimirlo: queda una carpeta con un zip por cadena.
3. `python3 -I pipeline/procesar.py <carpeta de zips> app/datos` (tarda 1 o 2 minutos).

## Probar

Servidor local `codigo-precio` (puerto 8770) en `.claude/launch.json` de Código Socios.

## Estado (2026-12-03)

- Funciona en la Mac con 16 cadenas (la descarga se cortó; faltan las del final del archivo).
- Sin publicar: Oscar pidió no subir nada hasta tenerlo armado.
- Los precios NO se pueden actualizar publicando en Netlify (15 créditos por publicación).

## Fotos de los productos

`python3 -I pipeline/fotos.py <carpeta datos> fotos/memoria.json [minutos]` busca la foto de cada
código de barras en los catálogos web de Carrefour y Jumbo (50 códigos por consulta) y arma
`datos/fotos/p<n>.json`. Lo ya buscado queda en `fotos/memoria.json`, así cada día solo se buscan
los productos nuevos. Hoy tiene foto el 54% de todos los productos, el 83% de los que están en
más de 100 zonas y el 99% de los más comunes.

## Historia de precios y avisos

`procesar.py` también deja `hoy.json`: el precio de lista de cada producto en cada cadena de súper
(la mediana entre zonas). `pipeline/historia.py hoy.json <historia> [<datos del sitio>]` lo suma a la
historia (rama `historia` del repositorio: solo los días en que cambió cada precio, últimos 120 días)
y publica `datos/historia/p<n>.json` (gráfico de cada producto) y `datos/movimientos.json` (lo que
subió y bajó en la semana, para la pantalla de Avisos). Para arrancar con historia, correr el robot a
mano con "sembrar" tildado: carga los 6 días anteriores que todavía publica el gobierno.
