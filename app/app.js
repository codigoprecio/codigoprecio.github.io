/* Código Precio — app web. Lee los archivos que arma pipeline/procesar.py en datos/. */
(function () {
  'use strict';

  var DATOS = 'datos/';
  var RADIO_KM = 15;      // se juntan las zonas a esta distancia de la persona
  var MAX_ZONAS = 4;
  var MAX_RESULTADOS = 60;

  var CHIPS = {
    hogar: ['Leche', 'Aceite', 'Yerba', 'Arroz', 'Fideos', 'Azúcar', 'Harina', 'Café', 'Pan lactal', 'Galletitas'],
    gastro: ['Harina 000', 'Aceite girasol', 'Queso cremoso', 'Muzzarella', 'Tomate triturado', 'Azúcar', 'Crema de leche', 'Manteca', 'Huevos', 'Papas']
  };

  // la misma compra en cada súper: [cómo se muestra, qué se busca]
  var CANASTA = {
    hogar: [['Leche', 'leche entera 1 l'], ['Aceite', 'aceite girasol 1,5 l'], ['Yerba', 'yerba mate 1 kg'],
      ['Arroz', 'arroz 1 kg'], ['Fideos', 'fideos spaghetti 500 g'], ['Azúcar', 'azucar 1 kg'],
      ['Harina', 'harina 000 1 kg'], ['Puré de tomate', 'pure tomate']],
    gastro: [['Harina', 'harina 000 1 kg'], ['Aceite', 'aceite girasol 1,5 l'], ['Tomate triturado', 'tomate triturado'],
      ['Azúcar', 'azucar 1 kg'], ['Crema', 'crema de leche'], ['Manteca', 'manteca'], ['Sal', 'sal fina'],
      ['Arroz', 'arroz 1 kg']]
  };

  // "San Miguel De Tucuman" -> "San Miguel de Tucuman"
  function lindo(nombre) {
    return String(nombre || '').split(' ').map(function (w, i) {
      return i && /^(de|del|la|las|los|y|el)$/i.test(w) ? w.toLowerCase() : w;
    }).join(' ');
  }

  function leer(clave, def) {
    try { var v = JSON.parse(localStorage.getItem(clave)); return v == null ? def : v; } catch (e) { return def; }
  }
  function guardar(clave, v) { try { localStorage.setItem(clave, JSON.stringify(v)); } catch (e) { /* sin lugar */ } }

  var S = {
    modo: leer('cp.modo', 'hogar'),
    pantalla: 'inicio',
    ean: null,
    q: '',
    punto: leer('cp.punto', null),
    lista: leer('cp.lista', {}),
    sigo: leer('cp.sigo', {}),          // productos que la persona sigue: { código: { d, precio, fecha } }
    avisosTab: 'baja',
    cant: leer('cp.cant', 10),          // gastronómico: para cuántos kg o litros se calcula el precio
    zonasIdx: null,
    activas: [],
    indices: {},
    prods: [],
    porEan: {},
    baldes: {},
    cargando: false,
    error: ''
  };

  var $pantalla = document.getElementById('pantalla');

  /* ---------- utilidades ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var fmt0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
  var fmt2 = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function plata(n) {
    if (n == null || isNaN(n)) return '—';
    return '$' + (Math.abs(n - Math.round(n)) < 0.005 ? fmt0.format(Math.round(n)) : fmt2.format(n));
  }
  function norm(t) {
    return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }
  function km(a, b) {
    var R = 6371, r = Math.PI / 180;
    var dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function distTexto(d) {
    if (d == null) return '';
    return d < 1 ? Math.round(d * 1000) + ' m' : (d < 10 ? d.toFixed(1).replace('.', ',') : Math.round(d)) + ' km';
  }
  function balde(ean, n) {
    var s = 0;
    for (var i = 0; i < ean.length; i++) s += ean.charCodeAt(i);
    return s % n;
  }
  function menor(a, b) { return a == null ? b : (b == null ? a : Math.min(a, b)); }
  function mayor(a, b) { return a == null ? b : (b == null ? a : Math.max(a, b)); }
  // precio más bajo que se muestra en la búsqueda según el modo
  function precioDesde(p) { return gastro() ? menor(p.min, p.bulto) : (p.min != null ? p.min : p.bulto); }
  // una oferta se puede comprar llevando q unidades si no es por bulto o si q llena el bulto
  function sePuede(o, q) { return !o.bulto || o.bulto <= 1 || q >= o.bulto; }
  function porUnidad(precio, ref) {
    if (!ref || !ref[0]) return null;
    return { precio: Math.round(precio / ref[0]), unidad: ref[1] };
  }
  function getJSON(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('No se pudo leer ' + url);
      return r.json();
    });
  }
  /* ---------- fotos ----------
     datos/fotos/p<n>.json: { código: "c814576" } (c = Carrefour, j = Jumbo + número de imagen) */
  var FOTO_HOST = { c: 'https://carrefourar.vteximg.com.br', j: 'https://jumboargentina.vteximg.com.br' };
  var fotosBaldes = {};
  function fotoURL(v, tam) {
    return FOTO_HOST[v[0]] + '/arquivos/ids/' + v.slice(1) + '-' + tam + '-' + tam + '/p.jpg';
  }
  function foto(ean, clase) {
    return '<span class="foto ' + (clase || '') + '" data-foto="' + esc(ean) + '" aria-hidden="true"></span>';
  }
  function ponerFotos() {
    var lugares = $pantalla.querySelectorAll('[data-foto]:not([data-lista])');
    lugares.forEach(function (el) {
      el.setAttribute('data-lista', '1');
      var ean = el.getAttribute('data-foto'), b = balde(ean, 32);
      var pr = fotosBaldes[b] || (fotosBaldes[b] = getJSON(DATOS + 'fotos/p' + b + '.json').catch(function () { return {}; }));
      pr.then(function (d) {
        var v = d[ean];
        if (!v || !FOTO_HOST[v[0]]) { el.classList.add('sin'); return; }
        var img = new Image();
        img.alt = ''; img.decoding = 'async'; img.loading = 'lazy';
        img.onload = function () { el.classList.add('con'); };
        img.onerror = function () { el.classList.add('sin'); img.remove(); };
        img.src = fotoURL(v, el.classList.contains('foto-grande') ? 500 : 160);
        el.appendChild(img);
      });
    });
  }

  /* ---------- historia de precios y avisos ----------
     movimientos.json: lo que cambió en la última semana, por cadena: mov = [código, cadena, antes, ahora, día]
     historia/p<n>.json: { código: { cadena: [[día, precio], ...] } } (solo los días en que cambió) */
  var CERO = Date.UTC(2026, 0, 1);
  function diaDe(f) { return Math.round((Date.parse(f + 'T00:00:00Z') - CERO) / 864e5); }
  function fechaCorta(dia) {
    return new Date(CERO + dia * 864e5).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '');
  }
  var movP = null, histBaldes = {};
  function cargarMov() {
    return movP || (movP = getJSON(DATOS + 'movimientos.json').catch(function () { return null; }));
  }
  function cargarHist(ean) {
    var b = balde(ean, 32);
    return histBaldes[b] || (histBaldes[b] = getJSON(DATOS + 'historia/p' + b + '.json').catch(function () { return {}; }));
  }
  function precioEn(serie, dia) {
    var p = null;
    for (var i = 0; i < serie.length && serie[i][0] <= dia; i++) p = serie[i][1];
    return p;
  }
  function cadenasZona() {
    var c = {};
    S.activas.forEach(function (id) {
      var cs = S.indices[id].cadenas;
      Object.keys(cs).forEach(function (k) { c[k] = cs[k]; });
    });
    return c;
  }
  // precio más barato hoy en la zona (lo que se compara contra el día en que lo empezó a seguir)
  function precioHoy(ean) { var p = S.porEan[ean]; return p ? (p.min != null ? p.min : p.bulto) : null; }
  function bajaron() {
    return Object.keys(S.sigo).filter(function (e) {
      var h = precioHoy(e); return h != null && h < S.sigo[e].precio;
    }).length;
  }
  function pct(antes, ahora) { return Math.round((ahora - antes) / antes * 100); }
  function cambioHTML(antes, ahora) {
    var v = pct(antes, ahora);
    if (!v) return '<span class="cambio">igual</span>';
    return '<span class="cambio ' + (v < 0 ? 'baja' : 'sube') + '">' + (v < 0 ? '−' : '+') + Math.abs(v) + '%</span>';
  }

  var gastro = function () { return S.modo === 'gastro'; };
  var palabraLista = function () { return gastro() ? 'pedido' : 'lista'; };

  /* ---------- datos ---------- */
  function cargarIndiceZonas() {
    if (S.zonasIdx) return Promise.resolve(S.zonasIdx);
    return getJSON(DATOS + 'zonas.json').then(function (d) {
      S.zonasIdx = d;
      var f = new Date(d.actualizado + 'T12:00:00');
      S.datosDeHoy = f.toDateString() === new Date().toDateString();
      var dia = f.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }).replace('.', '');
      // el robot trae los precios a la tarde: a la mañana todavía se ven los de ayer, y no hay que decir "de hoy"
      document.getElementById('actualizado').textContent = (S.datosDeHoy ? 'Precios de hoy · ' : 'Precios del ') + dia;
      return d;
    });
  }

  function zonasCerca(punto) {
    var zs = S.zonasIdx.zonas.map(function (z) { return { z: z, d: km(punto, z) }; })
      .sort(function (a, b) { return a.d - b.d; });
    var cerca = zs.filter(function (x) { return x.d <= RADIO_KM; }).slice(0, MAX_ZONAS);
    return cerca.length ? cerca.map(function (x) { return x.z.id; }) : [zs[0].z.id];
  }

  function activarZonas(ids) {
    S.cargando = true; S.error = ''; render();
    return Promise.all(ids.map(function (id) {
      if (S.indices[id]) return S.indices[id];
      return getJSON(DATOS + 'zonas/' + id + '/indice.json').then(function (d) { S.indices[id] = d; return d; });
    })).then(function () {
      S.activas = ids;
      unirProductos();
      S.cargando = false;
      render();
    }).catch(function (e) {
      S.cargando = false; S.error = 'No pudimos cargar los precios de tu zona. Probá de nuevo.';
      render();
      console.error(e);
    });
  }

  function unirProductos() {
    var mapa = {};
    S.activas.forEach(function (id) {
      S.indices[id].productos.forEach(function (p) {
        // p: [código, nombre, marca, más barato suelto, más caro suelto, cadenas, envase, más barato por bulto]
        var x = mapa[p[0]];
        if (!x) {
          mapa[p[0]] = { ean: p[0], d: p[1], m: p[2], min: p[3], max: p[4], n: p[5], ref: p[6], bulto: p[7], bu: p[8] || null, buscar: norm(p[1] + ' ' + p[2]) };
        } else {
          x.min = menor(x.min, p[3]); x.max = mayor(x.max, p[4]); x.n = Math.max(x.n, p[5]); if (p[7] != null && (x.bulto == null || p[7] < x.bulto)) { x.bulto = p[7]; x.bu = p[8] || null; }
        }
      });
    });
    S.porEan = mapa;
    S.prods = Object.keys(mapa).map(function (k) { return mapa[k]; }).sort(function (a, b) { return b.n - a.n; });
  }

  // Ofertas de un producto en las zonas activas: la más barata de cada cadena.
  function ofertas(ean) {
    return Promise.all(S.activas.map(function (id) {
      var idx = S.indices[id];
      var b = balde(ean, idx.baldes);
      var clave = id + '/' + b;
      var p = S.baldes[clave] || getJSON(DATOS + 'zonas/' + id + '/p' + b + '.json');
      S.baldes[clave] = p;
      return Promise.resolve(p).then(function (d) {
        // o: [cadena, precio, n° de sucursal, bulto (0 = súper), precio de lista, leyenda de promo]
        return (d[ean] || []).map(function (o) {
          var suc = idx.sucursales[o[0] + '-' + o[2]] || ['', '', '', null, null];
          return {
            cadena: o[0], nombre: idx.cadenas[o[0]] || 'Comercio', precio: o[1], lista: o[4] || o[1], promo: o[5] || '',
            bulto: o[3] || 0, mayorista: (idx.mayoristas || []).indexOf(o[0]) !== -1,
            sucursal: suc[0], dir: suc[1], localidad: suc[2],
            dist: (S.punto && suc[3] != null) ? km(S.punto, { lat: suc[3], lon: suc[4] }) : null
          };
        });
      });
    })).then(function (listas) {
      var porCadena = {};
      listas.forEach(function (l) {
        l.forEach(function (o) {
          var a = porCadena[o.cadena];
          if (!a || o.precio < a.precio || (o.precio === a.precio && (o.dist || 0) < (a.dist || 0))) porCadena[o.cadena] = o;
        });
      });
      return Object.keys(porCadena).map(function (k) { return porCadena[k]; })
        .sort(function (a, b) { return a.precio - b.precio; });
    });
  }

  function buscar(q) {
    var t = norm(q).split(/\s+/).filter(Boolean);
    if (!t.length) return [];
    var res = [];
    for (var i = 0; i < S.prods.length && res.length < 400; i++) {
      var p = S.prods[i];
      var ok = true;
      for (var j = 0; j < t.length; j++) if (p.buscar.indexOf(t[j]) === -1) { ok = false; break; }
      if (ok) res.push(p);
    }
    var primera = t[0];
    res.sort(function (a, b) {
      var ea = a.buscar.indexOf(primera) === 0 ? 0 : 1, eb = b.buscar.indexOf(primera) === 0 ? 0 : 1;
      return ea - eb || b.n - a.n;
    });
    res = res.slice(0, MAX_RESULTADOS);
    if (gastro()) {
      // para el negocio importa el precio por kilo o litro: los que no lo tienen van al final
      // ordenado por lo que sale el kilo o litro comprando la cantidad elegida (sueltos o bultos)
      var kilo = function (p) { var c = paraCantidad(p, S.cant); return c && c.cant ? c.total / c.cant : Infinity; };
      res.sort(function (a, b) { return kilo(a) - kilo(b); });
    }
    return res;
  }

  /* ---------- pantallas ---------- */
  var ICONO_BUSCAR = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  var ICONO_CAMPANA = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>';
  var ICONO_PIN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-12a7 7 0 0 1 14 0c0 5.8-7 12-7 12Z"/><circle cx="12" cy="9" r="2.5"/></svg>';
  var TAG_MAY = '<span class="tag-may">Mayorista</span>';

  // precio como en la góndola: los centavos chiquitos arriba
  function precioHTML(n) {
    if (n == null || isNaN(n)) return '—';
    var ent = Math.floor(n + 1e-9), c = Math.round((n - ent) * 100);
    if (c === 100) { ent++; c = 0; }
    return '$' + fmt0.format(ent) + (c ? '<sup>,' + (c < 10 ? '0' : '') + c + '</sup>' : '');
  }

  function vistaZona() {
    return '' +
      '<div class="portada"><h1 class="titular">¿Dónde hacés las compras?</h1>' +
      '<p class="bajada">Te mostramos los precios de los súper y mayoristas que tenés cerca.</p></div>' +
      '<button type="button" class="boton" data-accion="gps">' + ICONO_PIN + 'Usar mi ubicación</button>' +
      (S.error ? '<p class="error">' + esc(S.error) + '</p>' : '') +
      '<label class="buscador">' + ICONO_BUSCAR + '<span class="oculto">Buscar ciudad</span>' +
      '<input type="search" id="q-zona" placeholder="O escribí tu ciudad o barrio" value="' + esc(S.qZona || '') + '" autocomplete="off"></label>' +
      '<div id="lugares">' + listaLugares() + '</div>';
  }

  function listaLugares() {
    var zonas = S.zonasIdx ? S.zonasIdx.zonas : [];
    var nombres = {};
    zonas.forEach(function (z) {
      var k = z.nombre;
      if (!nombres[k]) nombres[k] = { nombre: k, z: z, suc: 0, otras: norm(k + ' ' + z.otras.join(' ')) };
      nombres[k].suc += z.sucursales;
    });
    var lista = Object.keys(nombres).map(function (k) { return nombres[k]; });
    var q = norm(S.qZona || '');
    var filtradas = lista.filter(function (x) { return !q || x.otras.indexOf(q) !== -1; })
      .sort(function (a, b) { return b.suc - a.suc; }).slice(0, 30);
    return (filtradas.length
        ? '<p class="seccion">' + (q ? 'Lugares encontrados' : 'Ciudades con más comercios') + '</p>' +
          '<div class="hoja">' + filtradas.map(function (x) {
            return '<button type="button" class="lugar" data-accion="ciudad" data-id="' + esc(x.z.id) + '">' +
              '<span>' + esc(lindo(x.nombre)) + '</span><span class="chico">' + x.suc + ' sucursales</span></button>';
          }).join('') + '</div>'
        : '<p class="bajada">Todavía no hay comercios con precios en ese lugar.</p>');
  }

  function vistaInicio() {
    if (S.cargando) return '<div class="cargando">Cargando los precios de tu zona…</div>';
    if (S.error) return '<p class="error">' + esc(S.error) + '</p><button type="button" class="boton" data-accion="zona">Elegir otra zona</button>';
    var h = '<label class="buscador">' + ICONO_BUSCAR +
      '<span class="oculto">Buscar producto</span>' +
      '<input type="search" id="q" placeholder="' + (gastro() ? 'Buscá un insumo: harina, muzzarella…' : 'Buscá: leche, aceite, yerba…') + '" value="' + esc(S.q) + '" autocomplete="off" enterkeyhint="search"></label>' +
      '<div class="chips">' + CHIPS[S.modo].map(function (c) {
        return '<button type="button" class="chip" data-accion="chip" data-q="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '</div>';
    return h + '<div id="resultados">' + cuerpoInicio() + '</div>';
  }

  // Lo que va debajo del buscador. Se redibuja solo esto mientras se escribe, sin tocar la caja de texto
  // (si se reemplaza la caja, en el celular se cierra el teclado y se pierden letras).
  function cuerpoInicio() {
    var h = '';
    var res = buscar(S.q);
    if (S.q && gastro() && res.length) h += selectorCantidad();
    if (!S.q) {
      var cadenas = {}, mayoristas = {};
      S.activas.forEach(function (id) {
        var z = S.indices[id];
        Object.keys(z.cadenas).forEach(function (k) {
          cadenas[z.cadenas[k]] = 1;
          if ((z.mayoristas || []).indexOf(k) !== -1) mayoristas[z.cadenas[k]] = 1;
        });
      });
      var nombres = Object.keys(cadenas).sort();
      h += '<div class="portada"><h1 class="titular">' + (gastro() ? 'Tus insumos,<br>al mejor precio.' : '¿Qué tenés<br>que comprar?') + '</h1>' +
        '<p class="bajada"><strong>' + fmt0.format(S.prods.length) + ' productos</strong> con precio ' + (S.datosDeHoy ? 'de hoy' : 'actualizado') + ' en ' + nombres.length +
        ' comercios cerca de ' + esc(lindo(S.punto.nombre)) + '.' +
        (gastro() ? ' Ordenados por precio por kilo o litro, con mayoristas.' : '') + '</p></div>' +
        '<div id="canasta">' + esqueletoCanasta() + '</div>';
      return h;
    }
    if (!res.length) {
      return h + '<p class="bajada">No encontramos "' + esc(S.q) + '" en los comercios de tu zona. Probá con otra palabra o con la marca.</p>';
    }
    h += '<p class="seccion">' + (gastro() ? 'Más barato por kilo o litro' : 'Resultados') + ' · ' +
      (res.length === MAX_RESULTADOS ? 'los primeros ' + MAX_RESULTADOS : res.length) + '</p>' +
      '<div class="hoja">' + res.map(filaProducto).join('') + '</div>';
    return h;
  }

  /* ---------- gastronómico: cuánto sale la cantidad que compra un negocio ----------
     La lista oficial trae envases chicos (1 kg, 1,5 L); los mayoristas además informan el precio
     por unidad comprando el bulto (por ejemplo 10 de 1 kg). Con eso se calcula lo que sale
     llevar 10, 25 o 50 kg: envases sueltos o bultos enteros, lo que sea más barato. */
  var CANTIDADES = [5, 10, 25, 50];
  function paraCantidad(p, cant) {
    if (!p.ref || !p.ref[0]) return null;
    var envases = Math.ceil(cant / p.ref[0] - 1e-9);
    var suelto = p.min != null ? { total: p.min * envases, envases: envases, bultos: 0 } : null;
    var bulto = null;
    if (p.bulto != null && p.bu) {
      var nb = Math.ceil(envases / p.bu);
      bulto = { total: p.bulto * p.bu * nb, envases: nb * p.bu, bultos: nb };
    } else if (p.bulto != null && p.min == null) {
      bulto = { total: p.bulto * envases, envases: envases, bultos: 1 };
    }
    var r = !suelto ? bulto : (!bulto ? suelto : (bulto.total < suelto.total ? bulto : suelto));
    if (r) r.cant = Math.round(r.envases * p.ref[0] * 100) / 100;
    return r;
  }
  function cantTexto(c, u) { return String(c).replace('.', ',') + ' ' + u; }
  function selectorCantidad() {
    var u = 'kg o L';
    return '<div class="cantidades"><span class="chico">Para comprar</span>' + CANTIDADES.map(function (c) {
      return '<button type="button" class="chip' + (S.cant === c ? ' activo' : '') + '" data-accion="cant" data-cant="' + c + '" aria-pressed="' + (S.cant === c) + '">' + c + '</button>';
    }).join('') + '<span class="chico">' + u + '</span></div>';
  }

  function filaProducto(p) {
    if (gastro() && p.ref) return filaGastro(p);
    var desde = precioDesde(p);
    var pu = porUnidad(desde, p.ref);
    var techo = mayor(p.max, p.bulto);
    var dif = techo > desde ? Math.round((techo - desde) / techo * 100) : 0;
    var porKilo = gastro() && pu;
    var porBulto = p.min == null || (gastro() && p.bulto != null && p.bulto < p.min);
    var meta = esc((p.m ? p.m + ' · ' : '') + p.n + (p.n === 1 ? ' comercio' : ' comercios')) +
      (dif >= 5 ? ' · <span class="verde">hasta ' + dif + '% menos</span>' : '');
    return '<button type="button" class="prod" data-accion="ver" data-ean="' + esc(p.ean) + '">' +
      foto(p.ean) + '<span class="prod-info"><span class="prod-nombre">' + esc(p.d) + '</span>' +
      '<span class="prod-meta">' + meta + '</span></span>' +
      '<span class="etq"><span class="etq-desde">' + (porBulto ? 'por bulto' : 'desde') + '</span>' +
      '<span class="etq-precio num">' + precioHTML(porKilo ? pu.precio : desde) + '</span>' +
      (porKilo ? '<span class="etq-unidad">por ' + pu.unidad + '</span>'
        : (pu ? '<span class="etq-unidad">' + plata(pu.precio) + '/' + pu.unidad + '</span>' : '')) +
      '</span></button>';
  }

  function filaGastro(p) {
    var c = paraCantidad(p, S.cant);
    var pu = porUnidad(precioDesde(p), p.ref);
    var como = !c ? '' : c.bultos ? c.bultos + (c.bultos === 1 ? ' bulto' : ' bultos') + (p.bu ? ' de ' + p.bu + ' × ' + cantTexto(p.ref[0], p.ref[1]) : '')
      : c.envases + ' × ' + cantTexto(p.ref[0], p.ref[1]);
    var meta = esc((p.m ? p.m + ' · ' : '') + p.n + (p.n === 1 ? ' comercio' : ' comercios')) +
      (pu ? ' · ' + plata(pu.precio) + '/' + pu.unidad : '');
    return '<button type="button" class="prod" data-accion="ver" data-ean="' + esc(p.ean) + '">' +
      foto(p.ean) + '<span class="prod-info"><span class="prod-nombre">' + esc(p.d) + '</span>' +
      '<span class="prod-meta">' + meta + '</span></span>' +
      '<span class="etq"><span class="etq-desde">' + (c ? cantTexto(c.cant, p.ref[1]) : 'desde') + '</span>' +
      '<span class="etq-precio num">' + precioHTML(c ? c.total : precioDesde(p)) + '</span>' +
      (c ? '<span class="etq-unidad">' + esc(como) + '</span>' : '') +
      '</span></button>';
  }

  function esqueletoCanasta() {
    var r = '';
    for (var i = 0; i < 5; i++) r += '<div class="rk esq"><span class="rk-pos"></span><span class="rk-nombre"><i></i></span><span class="rk-total"><i></i></span><span class="barra"><i></i></span></div>';
    return '<div class="canasta"><div class="canasta-cab"><span class="canasta-titulo">La misma compra en cada súper</span>' +
      '<span class="chico">Comparando…</span></div>' + r + '</div>';
  }

  // Elige un producto por cada renglón de la canasta: el que más comercios de la zona tienen
  function elegirCanasta() {
    return CANASTA[S.modo].map(function (c) {
      var r = buscar(c[1]).slice(0, 15).sort(function (a, b) { return b.n - a.n; });
      return r.length ? { etiqueta: c[0], p: r[0] } : null;
    }).filter(Boolean);
  }

  function pintarCanasta() {
    var items = elegirCanasta();
    var clave = S.activas.join(',') + '|' + S.modo;
    Promise.all(items.map(function (it) { return ofertas(it.p.ean); })).then(function (todas) {
      var cont = document.getElementById('canasta');
      if (!cont || S.activas.join(',') + '|' + S.modo !== clave) return;
      // precio de cada producto en cada comercio (en Hogar, sin los bultos de mayorista)
      var cads = {};
      todas.forEach(function (l, i) {
        l.forEach(function (o) {
          if (!gastro() && !sePuede(o, 1)) return;
          var c = cads[o.cadena] = cads[o.cadena] || { nombre: o.nombre, may: o.mayorista, precios: {} };
          c.precios[i] = o.precio;
        });
      });
      var ids = Object.keys(cads);
      // para comparar parejo: los productos que tienen casi todos, y los comercios que tienen todos esos
      var comunes = items.map(function (_, i) { return i; }).filter(function (i) {
        return ids.filter(function (k) { return cads[k].precios[i] != null; }).length >= Math.ceil(ids.length * 0.7);
      });
      var ranking = ids.filter(function (k) {
        return comunes.every(function (i) { return cads[k].precios[i] != null; });
      }).map(function (k) {
        return { nombre: cads[k].nombre, may: cads[k].may, total: comunes.reduce(function (a, i) { return a + cads[k].precios[i]; }, 0) };
      }).sort(function (a, b) { return a.total - b.total; });
      if (comunes.length < 4 || ranking.length < 2) { cont.innerHTML = ''; return; }
      S.canasta = comunes.map(function (i) { return items[i].p; });
      var min = ranking[0].total, max = ranking[ranking.length - 1].total;
      var h = '<div class="canasta"><div class="canasta-cab"><span class="canasta-titulo">La misma compra en cada súper</span>' +
        '<span class="chico">' + esc(comunes.map(function (i) { return items[i].etiqueta; }).join(', ')) + '. Uno de cada uno.</span></div>' +
        ranking.map(function (r, i) {
          var ancho = max > min ? 18 + 82 * (r.total - min) / (max - min) : 100;
          return '<div class="rk' + (i === 0 ? ' gana' : '') + '"><span class="rk-pos">' + (i + 1) + '</span>' +
            '<span class="rk-nombre">' + esc(r.nombre) + (r.may ? ' ' + TAG_MAY : '') + '</span>' +
            '<span class="rk-total num">' + precioHTML(r.total) + '</span>' +
            '<span class="barra" aria-hidden="true"><i style="width:' + ancho.toFixed(1) + '%"></i></span>' +
            '<span class="rk-dif">' + (i ? '+' + plata(r.total - min) : 'el más barato') + '</span></div>';
        }).join('') +
        '<p class="canasta-pie">Comprando en <b>' + esc(ranking[0].nombre) + '</b> pagás <b class="verde">' + plata(max - min) +
        ' menos</b> que en ' + esc(ranking[ranking.length - 1].nombre) + ' por lo mismo.</p>' +
        '<button type="button" class="boton boton-suave" data-accion="canasta">Agregar estos productos a mi ' + palabraLista() + '</button>' +
        '</div>';
      cont.innerHTML = h;
    }).catch(function (e) {
      console.error(e);
      var cont = document.getElementById('canasta');
      if (cont) cont.innerHTML = '';
    });
  }

  function vistaDetalle() {
    var p = S.porEan[S.ean];
    if (!p) return '<button type="button" class="volver" data-accion="volver">‹ Volver</button><p class="bajada">No encontramos el producto.</p>';
    var enLista = S.lista[p.ean] ? S.lista[p.ean].q : 0;
    return '<button type="button" class="volver" data-accion="volver">' +
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>Volver</button>' +
      foto(p.ean, 'foto-grande') + '<div class="ficha"><h1 class="titulo-2">' + esc(p.d) + '</h1>' +
      '<span class="chico">' + esc([p.m, 'código ' + p.ean].filter(Boolean).join(' · ')) + '</span></div>' +
      '<div id="ofertas"><div class="cargando">Buscando precios…</div></div>' +
      '<div id="historia"></div>' +
      '<button type="button" class="boton boton-negro" data-accion="agregar" data-ean="' + esc(p.ean) + '">' +
      (enLista ? 'Agregar otro a tu ' : 'Agregar a tu ') + palabraLista() + '</button>' +
      '<button type="button" class="boton boton-borde' + (S.sigo[p.ean] ? ' siguiendo' : '') + '" data-accion="seguir" data-ean="' + esc(p.ean) + '">' +
      ICONO_CAMPANA + (S.sigo[p.ean] ? 'Te avisamos si cambia · dejar de seguir' : 'Avisame si baja o sube') + '</button>' +
      (enLista ? '<p class="ok">Tenés ' + enLista + ' en tu ' + palabraLista() + '</p>' : '');
  }

  // Gráfico: el precio de lista más barato entre los súper de la zona, día por día
  function pintarHistoria(p, lista) {
    var cont = document.getElementById('historia');
    if (!cont) return;
    var cads = {};
    lista.forEach(function (o) { if (!o.bulto) cads[o.cadena] = o.nombre; });
    Promise.all([cargarHist(p.ean), cargarMov()]).then(function (r) {
      var h = r[0][p.ean] || {}, mov = r[1];
      if (!mov || !document.getElementById('historia') || S.ean !== p.ean) return;
      var hoy = diaDe(mov.fecha);
      var series = Object.keys(cads).filter(function (c) { return h[c]; }).map(function (c) { return h[c]; });
      if (!series.length) { cont.innerHTML = ''; return; }
      var desde = Math.max(hoy - 59, Math.min.apply(null, series.map(function (s) { return s[0][0]; })));
      var pts = [];
      for (var d = desde; d <= hoy; d++) {
        var m = null;
        series.forEach(function (s) { var v = precioEn(s, d); if (v != null) m = m == null ? v : Math.min(m, v); });
        if (m != null) pts.push([d, m]);
      }
      var titulo = '<p class="seccion">Cómo se movió el precio</p>';
      if (pts.length < 2 || mov.dias < 2) {
        cont.innerHTML = titulo + '<div class="bloque grafico-vacio"><p class="bajada">Empezamos a guardar los precios el ' + fechaCorta(desde) +
          '. En unos días vas a ver acá si sube o baja.</p></div>';
        return;
      }
      var vals = pts.map(function (x) { return x[1]; });
      var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
      var margen = hi > lo ? (hi - lo) * 0.35 : lo * 0.05;
      var y0 = lo - margen, y1 = hi + margen;
      var W = 320, H = 110, pad = 8;
      var d0 = pts[0][0], d1 = pts[pts.length - 1][0];
      var x = function (d) { return pad + (W - 2 * pad) * (d - d0) / Math.max(1, d1 - d0); };
      var y = function (v) { return H - pad - (H - 2 * pad) * (v - y0) / (y1 - y0); };
      // escalones: el precio sigue igual hasta el día que cambia (el cambio se dibuja en diagonal corta)
      var dPath = '', prev = null;
      pts.forEach(function (q, i) {
        var xx = x(q[0]), yy = y(q[1]);
        if (!i) dPath = 'M' + xx.toFixed(1) + ' ' + yy.toFixed(1);
        else if (q[1] !== prev[1]) dPath += ' L' + (xx - Math.min(10, (xx - x(prev[0])) * 0.6)).toFixed(1) + ' ' + y(prev[1]).toFixed(1) + ' L' + xx.toFixed(1) + ' ' + yy.toFixed(1);
        else dPath += ' L' + xx.toFixed(1) + ' ' + yy.toFixed(1);
        prev = q;
      });
      var area = dPath + ' L' + x(d1).toFixed(1) + ' ' + H + ' L' + x(d0).toFixed(1) + ' ' + H + ' Z';
      var fin = pts[pts.length - 1], baja = fin[1] < pts[0][1];
      var primero = pts[0][1], ultimo = pts[pts.length - 1][1];
      var v = pct(primero, ultimo);
      var frase = !v ? 'No cambió desde el ' + fechaCorta(pts[0][0]) + '.'
        : (v < 0 ? 'Bajó ' : 'Subió ') + Math.abs(v) + '% desde el ' + fechaCorta(pts[0][0]) + ' (' + plata(primero) + ' → ' + plata(ultimo) + ').';
      cont.innerHTML = titulo + '<div class="bloque grafico">' +
        '<p class="grafico-frase' + (v < 0 ? ' verde' : '') + '">' + frase + '</p>' +
        '<div class="grafico-caja"><svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" class="grafico-svg" aria-hidden="true">' +
        '<path d="' + area + '" class="grafico-area' + (baja ? ' baja' : '') + '"/>' +
        '<path d="' + dPath + '" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>' +
        '<span class="grafico-punto' + (baja ? ' baja' : '') + '" style="left:' + (x(d1) / W * 100).toFixed(2) + '%;top:' + (y(fin[1]) / H * 100).toFixed(2) + '%"></span></div>' +
        '<div class="grafico-pie"><span>' + fechaCorta(pts[0][0]) + '</span><span>' + plata(lo) + ' – ' + plata(hi) + '</span><span>hoy</span></div>' +
        '<p class="fuente">Precio de lista más bajo entre los súper de tu zona, sin promociones.</p></div>';
    });
  }

  function dondeTexto(o) {
    return [o.sucursal, o.dir].filter(Boolean).join(' · ') + (o.dist != null ? ' · a ' + distTexto(o.dist) : '');
  }

  // gastronómico: lo que sale en ese comercio la cantidad elegida
  function totalOferta(o, p) {
    if (!gastro() || !p.ref || !p.ref[0]) return '';
    var env = Math.ceil(S.cant / p.ref[0] - 1e-9), t, como;
    if (o.bulto > 1) { var nb = Math.ceil(env / o.bulto); t = o.precio * o.bulto * nb; como = nb + (nb === 1 ? ' bulto' : ' bultos') + ' de ' + o.bulto; }
    else { t = o.precio * env; como = env + ' × ' + cantTexto(p.ref[0], p.ref[1]); }
    return '<br><b>' + S.cant + ' ' + p.ref[1] + ': ' + plata(t) + '</b> (' + como + ')';
  }

  function corredor(o, p, min, max, gana) {
    var ancho = max > min ? 30 + 70 * (o.precio - min) / (max - min) : 100;
    return '<div class="corredor' + (gana ? ' gana' : '') + '">' +
      '<span class="corredor-nombre">' + esc(o.nombre) + (o.mayorista ? ' ' + TAG_MAY : '') + '</span>' +
      '<span class="corredor-precio num">' + precioHTML(o.precio) + '</span>' +
      '<span class="corredor-donde">' + esc(dondeTexto(o)) +
      (o.bulto > 1 ? ' · bulto de ' + o.bulto + ' (' + plata(o.precio * o.bulto) + ')' : '') +
      (o.promo ? '<br><b>Promo:</b> ' + esc(o.promo) : '') + totalOferta(o, p) + '</span>' +
      '<span class="corredor-dif">' + (gana ? 'el más barato' : '+' + plata(o.precio - min)) + '</span>' +
      '<span class="barra" aria-hidden="true"><i style="width:' + ancho.toFixed(1) + '%"></i></span>' +
      '</div>';
  }

  function pintarOfertas(p, lista) {
    var cont = document.getElementById('ofertas');
    if (!cont) return;
    if (!lista.length) { cont.innerHTML = '<p class="bajada">No hay precios cargados para este producto en tu zona.</p>'; return; }
    // en Hogar, primero lo que se compra suelto; los bultos de mayorista van aparte
    var arriba = gastro() ? lista : lista.filter(function (o) { return sePuede(o, 1); });
    var bultos = gastro() ? [] : lista.filter(function (o) { return !sePuede(o, 1); });
    if (!arriba.length) { arriba = bultos; bultos = []; }
    var g = arriba[0], peor = arriba[arriba.length - 1];
    var min = g.precio, max = peor.precio;
    var pu = porUnidad(g.precio, p.ref);
    var h = '<div class="ganador">' +
      '<p class="seccion" style="margin:0">' + (arriba.length > 1 ? 'El más barato cerca tuyo' : 'Precio en tu zona') + '</p>' +
      '<div class="ganador-fila"><div style="display:flex;flex-direction:column;gap:5px;min-width:0">' +
      '<span class="ganador-cadena">' + esc(g.nombre) + '</span>' +
      (g.mayorista ? '<span>' + TAG_MAY + (g.bulto > 1 ? ' <span class="chico">bulto de ' + g.bulto + '</span>' : '') + '</span>' : '') +
      '<span class="chico">' + esc(dondeTexto(g)) + totalOferta(g, p).replace(/<br>/g, ' · ').replace(/<\/?b>/g, '') + '</span>' +
      (g.promo ? '<span class="promo"><b>Promo:</b> ' + esc(g.promo) + '</span>' : '') +
      '</div><div class="etq">' +
      (g.promo && g.lista > g.precio ? '<span class="etq-desde" style="text-decoration:line-through">' + plata(g.lista) + '</span>' : '') +
      '<span class="etq-precio num">' + precioHTML(g.precio) + '</span>' +
      (g.bulto > 1 ? '<span class="etq-unidad">c/u por bulto</span>' : (pu ? '<span class="etq-unidad">' + plata(pu.precio) + '/' + pu.unidad + '</span>' : '')) +
      '</div></div>' +
      (arriba.length > 1 && max > min
        ? '<p class="ahorro">' + (gastro() && p.ref && p.ref[0]
            ? 'Para ' + S.cant + ' ' + p.ref[1] + ' gastás <strong>' + plata((max - min) * Math.ceil(S.cant / p.ref[0] - 1e-9)) + ' menos</strong> que en ' + esc(peor.nombre)
            : 'Hasta <strong>' + plata(max - min) + ' menos</strong> que en ' + esc(peor.nombre)) +
          ' (' + Math.round((max - min) / max * 100) + '% de diferencia).</p>'
        : '') +
      '</div>';
    if (arriba.length > 1) {
      h += '<p class="seccion">Todos los precios · ' + arriba.length + ' comercios</p>' +
        '<div class="bloque carrera" style="padding:4px 16px">' +
        arriba.map(function (o, i) { return corredor(o, p, min, max, i === 0); }).join('') + '</div>';
    }
    if (bultos.length) {
      var bmin = bultos[0].precio, bmax = bultos[bultos.length - 1].precio;
      h += '<p class="seccion">Si comprás por bulto</p>' +
        '<div class="bloque carrera" style="padding:4px 16px">' +
        bultos.map(function (o) { return corredor(o, p, Math.min(bmin, min), Math.max(bmax, max), false); }).join('') + '</div>';
    }
    h += '<p class="fuente">Precio más bajo de cada comercio entre sus sucursales de tu zona. Las promos pueden tener condiciones (cantidad, tarjeta, día).</p>';
    cont.innerHTML = '<div style="display:flex;flex-direction:column;gap:14px">' + h + '</div>';
  }

  function vistaLista() {
    var eans = Object.keys(S.lista).filter(function (e) { return S.lista[e].q > 0; });
    var h = '<h1 class="titular">' + (gastro() ? 'Tu pedido' : 'Tu lista') + '</h1>';
    if (!eans.length) {
      return h + '<p class="bajada">Agregá lo que tenés que comprar y te decimos dónde sale más barato todo junto.</p>' +
        '<button type="button" class="boton" data-ir="inicio">' + ICONO_BUSCAR + 'Buscar productos</button>';
    }
    h += '<div id="carrito"><div class="cargando">Calculando la compra más barata…</div></div>';
    h += '<p class="seccion">Productos · ' + eans.length + '</p><div class="hoja">' + eans.map(function (e) {
      var it = S.lista[e];
      return '<div class="renglon">' + foto(e, 'foto-chica') + '<div class="renglon-info"><span class="prod-nombre">' + esc(it.d) + '</span>' +
        '<span class="chico" id="donde-' + esc(e) + '">…</span></div>' +
        '<div class="cantidad"><button type="button" aria-label="Uno menos" data-accion="menos" data-ean="' + esc(e) + '">−</button>' +
        '<span aria-label="Cantidad">' + it.q + '</span>' +
        '<button type="button" aria-label="Uno más" data-accion="mas" data-ean="' + esc(e) + '">+</button></div></div>';
    }).join('') + '</div>' +
      '<button type="button" class="boton boton-borde" data-accion="vaciar">Vaciar ' + palabraLista() + '</button>';
    return h;
  }

  function pintarCarrito() {
    var eans = Object.keys(S.lista).filter(function (e) { return S.lista[e].q > 0; });
    Promise.all(eans.map(function (e) { return ofertas(e); })).then(function (todas) {
      var cont = document.getElementById('carrito');
      if (!cont) return;
      var repartido = 0, faltan = [], porCadena = {}, cadenasNombre = {};
      var totales = {}; // cadena -> {total, cuantos}
      eans.forEach(function (e, i) {
        var q = S.lista[e].q;
        // solo cuentan los mayoristas si la cantidad llena el bulto
        var l = todas[i].filter(function (o) { return sePuede(o, q); });
        var el = document.getElementById('donde-' + e);
        if (!l.length) {
          var b = todas[i][0];
          faltan.push(S.lista[e].d);
          if (el) el.textContent = b ? 'Solo por bulto: ' + b.nombre + ', llevando ' + b.bulto + ' a ' + plata(b.precio) + ' c/u' : 'Sin precio en tu zona';
          return;
        }
        repartido += l[0].precio * q;
        (porCadena[l[0].nombre] = porCadena[l[0].nombre] || []).push({ d: S.lista[e].d, q: q, precio: l[0].precio });
        var txt = 'Más barato en ' + l[0].nombre + ' · ' + plata(l[0].precio) + ' c/u';
        var bulto = todas[i].filter(function (o) { return !sePuede(o, q) && o.precio < l[0].precio; })[0];
        if (bulto) txt += '. Llevando ' + bulto.bulto + ' en ' + bulto.nombre + ' sale ' + plata(bulto.precio) + ' c/u';
        if (el) el.textContent = txt;
        l.forEach(function (o) {
          cadenasNombre[o.cadena] = o.nombre;
          var t = totales[o.cadena] = totales[o.cadena] || { total: 0, cuantos: 0 };
          t.total += o.precio * q; t.cuantos++;
        });
      });
      var conPrecio = eans.length - faltan.length;
      var completas = Object.keys(totales).filter(function (k) { return totales[k].cuantos === conPrecio; })
        .map(function (k) { return { nombre: cadenasNombre[k], total: totales[k].total }; })
        .sort(function (a, b) { return a.total - b.total; });
      var tiendas = Object.keys(porCadena);
      var hoy = new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long' });
      var h = '<div class="ticket"><div class="ticket-cab"><strong>Tu compra más barata</strong>' +
        '<span class="chico">' + esc(hoy) + ' · ' + esc(S.punto.nombre) + ' · ' +
        (tiendas.length === 1 ? 'todo en un lugar' : 'en ' + tiendas.length + ' comercios') + '</span></div>';
      tiendas.forEach(function (c) {
        var sub = porCadena[c].reduce(function (a, x) { return a + x.q * x.precio; }, 0);
        h += '<div class="ticket-grupo"><div class="ticket-tienda"><span>' + esc(c) + '</span><span>' + plata(sub) + '</span></div>' +
          porCadena[c].map(function (x) {
            return '<div class="ticket-linea"><span>' + x.q + ' × ' + esc(x.d) + '</span><span>' + plata(x.q * x.precio) + '</span></div>';
          }).join('') + '</div>';
      });
      h += '<div class="ticket-total"><span>TOTAL</span><span class="num">' + precioHTML(repartido) + '</span></div>';
      if (completas.length && tiendas.length > 1) {
        h += '<div class="ticket-compara"><span>Todo junto en ' + esc(completas[0].nombre) + '</span><span>' + plata(completas[0].total) + '</span></div>';
      }
      if (completas.length > 1) {
        var peor = completas[completas.length - 1];
        h += '<div class="ticket-ahorro"><span>Ahorrás frente a ' + esc(peor.nombre) + '</span><span class="num">' + precioHTML(peor.total - repartido) + '</span></div>';
      }
      if (faltan.length) h += '<p class="aviso-txt" style="margin-top:12px">Sin precio para esa cantidad en tu zona: ' + esc(faltan.join(', ')) + '</p>';
      h += '</div>';
      cont.innerHTML = h;
    }).catch(function (e) {
      console.error(e);
      var cont = document.getElementById('carrito');
      if (cont) cont.innerHTML = '<p class="error">No pudimos calcular la compra. Probá de nuevo.</p>';
    });
  }

  function vistaAvisos() {
    var h = '<h1 class="titular">Avisos</h1>';
    var sig = Object.keys(S.sigo);
    h += '<p class="seccion">Lo que seguís' + (sig.length ? ' · ' + sig.length : '') + '</p>';
    if (!sig.length) {
      h += '<div class="bloque"><p class="bajada">Entrá a un producto y tocá <b>Avisame si baja o sube</b>. Acá vas a ver cuánto cambió desde ese día.</p></div>';
    } else {
      h += '<div class="hoja">' + sig.map(function (e) {
        var it = S.sigo[e], ahora = precioHoy(e);
        var meta = ahora == null ? 'Sin precio hoy en tu zona'
          : 'Desde el ' + fechaCorta(diaDe(it.fecha)) + ' · antes ' + plata(it.precio);
        return '<button type="button" class="prod" data-accion="ver" data-ean="' + esc(e) + '">' + foto(e) +
          '<span class="prod-info"><span class="prod-nombre">' + esc(it.d) + '</span><span class="prod-meta">' + esc(meta) + '</span></span>' +
          '<span class="etq"><span class="etq-precio num">' + (ahora != null ? precioHTML(ahora) : '—') + '</span>' +
          (ahora != null ? cambioHTML(it.precio, ahora) : '') + '</span></button>';
      }).join('') + '</div>';
    }
    h += '<div id="movimientos"><div class="cargando">Buscando qué cambió…</div></div>';
    if (gastro()) {
      h += '<div class="franja"><strong>Plan Gastronómico · [PRECIO DEL ABONO] por mes</strong>' +
        '<p>Pedido semanal con la compra más barata, precios de mayoristas, aviso apenas sube un insumo y cuánto ahorraste en el mes.</p></div>';
    }
    h += '<p class="fuente">Los cambios se calculan con el precio de lista que cada cadena informa a Precios Claros (SEPA, Secretaría de Comercio), sin promociones. Se actualiza todos los días.</p>';
    return h;
  }

  function pintarMovimientos() {
    cargarMov().then(function (mov) {
      var cont = document.getElementById('movimientos');
      if (!cont || S.pantalla !== 'avisos') return;
      if (!mov || !mov.mov.length || mov.dias < 2) {
        cont.innerHTML = '<p class="seccion">Qué cambió cerca tuyo</p><div class="bloque"><p class="bajada">Empezamos a guardar los precios de cada día' +
          (mov ? ' el ' + fechaCorta(diaDe(mov.desde)) : '') + '. Desde mañana vas a ver acá qué subió y qué bajó en los súper de tu zona.</p></div>';
        return;
      }
      var cz = cadenasZona(), baja = S.avisosTab === 'baja';
      var mejor = {};
      mov.mov.forEach(function (m) {
        if (!cz[m[1]] || !S.porEan[m[0]]) return;
        var v = (m[3] - m[2]) / m[2];
        if (baja ? v >= 0 : v <= 0) return;
        if (!mejor[m[0]] || Math.abs(v) > Math.abs(mejor[m[0]].v)) mejor[m[0]] = { m: m, v: v };
      });
      var filas = Object.keys(mejor).map(function (e) { return mejor[e]; })
        .sort(function (a, b) { return (S.porEan[b.m[0]].n - S.porEan[a.m[0]].n) || (Math.abs(b.v) - Math.abs(a.v)); })
        .slice(0, 40);
      var h = '<div class="mov-cab"><p class="seccion" style="margin:0">Qué cambió cerca tuyo</p><span class="chico">desde el ' + fechaCorta(diaDe(mov.desde)) + '</span></div>' +
        '<div class="modos modos-chicos" role="group" aria-label="Bajas o subas">' +
        '<button type="button" data-accion="tab-avisos" data-tab="baja" aria-pressed="' + baja + '">Bajaron</button>' +
        '<button type="button" data-accion="tab-avisos" data-tab="sube" aria-pressed="' + !baja + '">Subieron</button></div>';
      if (!filas.length) {
        h += '<div class="bloque"><p class="bajada">' + (baja ? 'Esta semana no bajó nada en los súper de tu zona.' : 'Esta semana no subió nada en los súper de tu zona.') + '</p></div>';
      } else {
        h += '<div class="hoja">' + filas.map(function (f) {
          var m = f.m, p = S.porEan[m[0]];
          return '<button type="button" class="prod" data-accion="ver" data-ean="' + esc(m[0]) + '">' + foto(m[0]) +
            '<span class="prod-info"><span class="prod-nombre">' + esc(p.d) + '</span>' +
            '<span class="prod-meta">' + esc(cz[m[1]]) + ' · antes ' + plata(m[2]) + '</span></span>' +
            '<span class="etq"><span class="etq-precio num">' + precioHTML(m[3]) + '</span>' + cambioHTML(m[2], m[3]) + '</span></button>';
        }).join('') + '</div>';
      }
      cont.innerHTML = h;
      ponerFotos();
    });
  }

  /* ---------- pintar ---------- */
  function render() {
    document.querySelectorAll('.modos button[data-modo]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.modo === S.modo));
    });
    document.getElementById('zona-nombre').textContent = S.punto ? lindo(S.punto.nombre) : 'Elegí tu zona';
    var n = Object.keys(S.lista).filter(function (e) { return S.lista[e].q > 0; }).length;
    document.getElementById('nav-lista').textContent = gastro() ? 'Pedido' : 'Mi lista';
    document.getElementById('nav-cuenta').innerHTML = n ? '<span class="contador">' + n + '</span>' : '';
    var activa = S.pantalla === 'detalle' ? 'inicio' : S.pantalla;
    document.querySelectorAll('.nav button').forEach(function (b) {
      if (b.dataset.ir === activa) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });

    var html;
    if (S.pantalla === 'zona' || !S.punto) html = vistaZona();
    else if (S.pantalla === 'detalle') html = vistaDetalle();
    else if (S.pantalla === 'lista') html = vistaLista();
    else if (S.pantalla === 'avisos') html = vistaAvisos();
    else html = vistaInicio();
    $pantalla.innerHTML = html;

    if ((S.pantalla === 'zona' || !S.punto)) {
      var qz = document.getElementById('q-zona');
      if (qz && S.focoZona) { qz.focus(); qz.setSelectionRange(qz.value.length, qz.value.length); }
    }
    if (S.pantalla === 'inicio' && S.punto) {
      var q = document.getElementById('q');
      if (q && S.foco) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
    }
    if (S.pantalla === 'detalle' && S.punto && S.porEan[S.ean]) {
      var p = S.porEan[S.ean];
      ofertas(p.ean).then(function (l) { if (S.pantalla === 'detalle' && S.ean === p.ean) { pintarOfertas(p, l); pintarHistoria(p, l); } })
        .catch(function (e) { console.error(e); var c = document.getElementById('ofertas'); if (c) c.innerHTML = '<p class="promo">No pudimos cargar los precios.</p>'; });
    }
    if (S.pantalla === 'lista' && S.punto) pintarCarrito();
    if (S.pantalla === 'avisos' && S.punto && !S.cargando) pintarMovimientos();
    var nb = bajaron();
    var $na = document.getElementById('nav-avisos');
    if ($na) $na.innerHTML = nb ? '<span class="contador">' + nb + '</span>' : '';
    if (S.pantalla === 'inicio' && S.punto && !S.q && !S.cargando && !S.error) pintarCanasta();
    ponerFotos();
    if (S.animar) {
      $pantalla.classList.remove('entra'); void $pantalla.offsetWidth; $pantalla.classList.add('entra');
      S.animar = false;
    }
  }

  function ir(pantalla) {
    S.pantalla = pantalla; S.foco = false; S.focoZona = false; S.animar = true;
    render();
    window.scrollTo(0, 0);
  }

  function elegirPunto(punto) {
    S.punto = punto;
    guardar('cp.punto', punto);
    S.pantalla = 'inicio';
    return activarZonas(zonasCerca(punto));
  }

  /* ---------- eventos ---------- */
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.modo) {
      S.modo = b.dataset.modo; guardar('cp.modo', S.modo); render(); return;
    }
    if (b.dataset.ir) { ir(b.dataset.ir); return; }
    if (b.id === 'zona-btn') { ir('zona'); return; }
    var a = b.dataset.accion;
    if (!a) return;
    if (a === 'zona') ir('zona');
    else if (a === 'gps') {
      if (!navigator.geolocation) { S.error = 'Tu celular no deja usar la ubicación. Buscá tu ciudad abajo.'; render(); return; }
      b.textContent = 'Buscando tu ubicación…';
      navigator.geolocation.getCurrentPosition(function (pos) {
        var pt = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        var ids = zonasCerca(pt);
        var z = S.zonasIdx.zonas.filter(function (x) { return x.id === ids[0]; })[0];
        pt.nombre = z ? z.nombre.split(',')[0] : 'Mi ubicación';
        elegirPunto(pt);
      }, function () {
        S.error = 'No pudimos usar tu ubicación. Buscá tu ciudad abajo.'; render();
      }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
    } else if (a === 'ciudad') {
      var z = S.zonasIdx.zonas.filter(function (x) { return x.id === b.dataset.id; })[0];
      if (z) elegirPunto({ lat: z.lat, lon: z.lon, nombre: z.nombre.split(',')[0] });
    } else if (a === 'chip') {
      S.q = b.dataset.q; S.foco = false; render();
    } else if (a === 'ver') {
      S.ean = b.dataset.ean; S.pantalla = 'detalle'; S.animar = true; render(); window.scrollTo(0, 0);
    } else if (a === 'canasta') {
      (S.canasta || []).forEach(function (p) {
        if (!S.lista[p.ean]) S.lista[p.ean] = { q: 1, d: p.d };
      });
      guardar('cp.lista', S.lista);
      ir('lista');
    } else if (a === 'volver') {
      ir('inicio');
    } else if (a === 'agregar') {
      var p = S.porEan[b.dataset.ean];
      var it = S.lista[p.ean] || { q: 0, d: p.d };
      it.q += 1; S.lista[p.ean] = it; guardar('cp.lista', S.lista);
      render();
    } else if (a === 'mas' || a === 'menos') {
      var e = b.dataset.ean;
      S.lista[e].q = Math.max(0, S.lista[e].q + (a === 'mas' ? 1 : -1));
      if (!S.lista[e].q) delete S.lista[e];
      guardar('cp.lista', S.lista); render();
    } else if (a === 'seguir') {
      var ps = S.porEan[b.dataset.ean];
      if (S.sigo[ps.ean]) delete S.sigo[ps.ean];
      else S.sigo[ps.ean] = { d: ps.d, precio: precioHoy(ps.ean), fecha: (S.zonasIdx && S.zonasIdx.actualizado) || new Date().toISOString().slice(0, 10) };
      guardar('cp.sigo', S.sigo); render();
    } else if (a === 'cant') {
      S.cant = +b.dataset.cant; guardar('cp.cant', S.cant);
      var rs = document.getElementById('resultados');
      if (rs) { rs.innerHTML = cuerpoInicio(); ponerFotos(); } else render();
    } else if (a === 'tab-avisos') {
      S.avisosTab = b.dataset.tab; pintarMovimientos();
    } else if (a === 'vaciar') {
      if (confirm('¿Vaciar tu ' + palabraLista() + '?')) { S.lista = {}; guardar('cp.lista', S.lista); render(); }
    }
  });

  var $top = document.querySelector('.top');
  window.addEventListener('scroll', function () {
    $top.classList.toggle('con-sombra', window.scrollY > 4);
  }, { passive: true });

  var tBuscar;
  document.addEventListener('input', function (ev) {
    if (ev.target.id === 'q') {
      S.q = ev.target.value;
      clearTimeout(tBuscar);
      tBuscar = setTimeout(function () {
        var cont = document.getElementById('resultados');
        if (!cont || S.pantalla !== 'inicio') { S.foco = true; render(); return; }
        cont.innerHTML = cuerpoInicio();
        ponerFotos();
        if (!S.q) pintarCanasta();
      }, 180);
    } else if (ev.target.id === 'q-zona') {
      S.qZona = ev.target.value;
      var lug = document.getElementById('lugares');
      if (lug) lug.innerHTML = listaLugares(); else { S.focoZona = true; render(); }
    }
  });

  /* ---------- arranque ----------
     Se puede abrir directo en una búsqueda desde otras apps:
     ?q=harina&modo=gastro (modo: hogar o gastro) */
  (function () {
    var u = new URLSearchParams(location.search);
    if (u.get('modo') === 'gastro' || u.get('modo') === 'hogar') { S.modo = u.get('modo'); guardar('cp.modo', S.modo); }
    if (u.get('q')) S.q = u.get('q').slice(0, 60);
    if (u.get('q') || u.get('modo')) history.replaceState(null, '', location.pathname);
  })();
  cargarIndiceZonas().then(function () {
    if (S.punto) return activarZonas(zonasCerca(S.punto));
    render();
  }).catch(function (e) {
    console.error(e);
    $pantalla.innerHTML = '<p class="promo">No pudimos cargar los datos de precios.</p>';
  });
})();
