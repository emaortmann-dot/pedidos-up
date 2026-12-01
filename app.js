'use strict';
/* App de pedidos – Grupo Up / Cleaning Up (PWA)
   Habla con el Apps Script (Api.gs). Sin señal: muestra lo último guardado y
   deja las operaciones en cola para enviarlas cuando vuelve la conexión. */

const LS = { url: 'gu_api_url', clave: 'gu_clave', cola: 'gu_cola', errores: 'gu_errores', cache: 'gu_cache_' };
let API_URL = (window.CONFIG && CONFIG.API_URL) || localStorage.getItem(LS.url) || '';
let CLAVE = localStorage.getItem(LS.clave) || '';
let D = null, PEDIDOS = [], ACTUAL = null, NUEVO = null;
let filtroEstado = 'PENDIENTE', filtroTipo = 'TODOS';
let F = { desde: '', hasta: '', servicio: '', proveedor: '', producto: '' };
let verFiltros = false;
let vista = 'inicio', sinSenal = false, enviando = false, instalador = null;

/* ---------- utilidades ---------- */
function $(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function app(html) { $('app').innerHTML = html; window.scrollTo(0, 0); }
function toast(msg, err) {
  const t = $('toast'); t.textContent = msg; t.className = err ? 'err' : ''; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, err ? 6000 : 3500);
}
function num(v) { if (v === '' || v == null) return NaN; return Number(String(v).replace(',', '.')); }
function fmt(n) { return (n == null || n === '') ? '' : (Math.round(n * 100) / 100).toLocaleString('es-AR'); }
function prod(nombre) { return D ? D.productos.find(p => p.nombre === nombre) : null; }
function badgeEstado(e) {
  const cls = e.indexOf('PARCIAL') >= 0 ? 'PARCIAL' : e.split(' ')[0];
  return '<span class="badge b-' + esc(cls) + '">' + esc(e) + '</span>';
}
function badgeTipo(t) { return '<span class="badge b-' + esc(t) + '">' + (t === 'SERVICIO' ? 'Servicio' : 'Proveedor') + '</span>'; }
function opciones(lista, sel) {
  return '<option value="">Elegir…</option>' + lista.map(x => '<option' + (x === sel ? ' selected' : '') + '>' + esc(x) + '</option>').join('');
}
function bloquear(b) { document.querySelectorAll('main button').forEach(x => { x.disabled = b; }); }
function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}
function leerLS(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
function guardarLS(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function hoyTxt() { return new Date().toLocaleDateString('es-AR'); }

/* ---------- comunicación con Apps Script ---------- */
class ErrRed extends Error {}

async function api(accion, datos, opId) {
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // evita el "preflight" CORS
      body: JSON.stringify({ accion: accion, datos: datos || {}, opId: opId || '', clave: CLAVE })
    });
  } catch (e) {
    throw new ErrRed('Sin conexión');
  }
  let j;
  try { j = await res.json(); }
  catch (e) { throw new Error('El servidor respondió algo inesperado. Revisá la URL y que la implementación "API" tenga acceso "Cualquier usuario".'); }
  if (!j.ok) throw new Error(j.error || 'Error desconocido');
  return j.data;
}

/** Lectura: intenta internet; sin señal usa la última copia guardada. */
async function leer(accion, datos, claveCache) {
  try {
    const r = await api(accion, datos);
    guardarLS(LS.cache + claveCache, r);
    marcarSenal(true);
    return r;
  } catch (e) {
    if (!(e instanceof ErrRed)) throw e;
    marcarSenal(false);
    const c = leerLS(LS.cache + claveCache, null);
    if (c === null) throw new Error('Sin conexión y sin datos guardados para mostrar.');
    return c;
  }
}

/** Escritura: si no hay señal queda en cola con un ID único (el servidor no la repite). */
async function escribir(accion, datos, desc) {
  const op = { opId: uid(), accion: accion, datos: datos, desc: desc, fecha: new Date().toLocaleString('es-AR') };
  try {
    const r = await api(accion, datos, op.opId);
    marcarSenal(true);
    return { online: true, r: r };
  } catch (e) {
    if (!(e instanceof ErrRed)) throw e;
    marcarSenal(false);
    const cola = leerLS(LS.cola, []);
    cola.push(op);
    guardarLS(LS.cola, cola);
    pintarEstado();
    return { online: false };
  }
}

async function procesarCola(manual) {
  if (enviando) return;
  let cola = leerLS(LS.cola, []);
  if (!cola.length) { if (manual) toast('No hay nada pendiente de enviar.'); return; }
  enviando = true;
  let enviados = 0;
  try {
    while (cola.length) {
      const op = cola[0];
      try {
        await api(op.accion, op.datos, op.opId);
        enviados++;
      } catch (e) {
        if (e instanceof ErrRed) { marcarSenal(false); break; }
        const errs = leerLS(LS.errores, []);
        errs.push(Object.assign({}, op, { error: e.message }));
        guardarLS(LS.errores, errs);
      }
      cola.shift();
      guardarLS(LS.cola, cola);
    }
  } finally {
    enviando = false;
  }
  if (enviados) {
    marcarSenal(true);
    toast(enviados === 1 ? 'Se envió 1 operación pendiente.' : 'Se enviaron ' + enviados + ' operaciones pendientes.');
    leer('datos', {}, 'datos').then(d => { cargarCatalogos(d); }).catch(() => {});
    if (vista === 'inicio') irInicio();
  } else if (manual && cola.length) {
    toast('Sigue sin conexión. Se envía solo cuando vuelva la señal.', true);
  }
  pintarEstado();
}

function marcarSenal(ok) { sinSenal = !ok; pintarEstado(); }

function pintarEstado() {
  const el = $('estado');
  const cola = leerLS(LS.cola, []), errs = leerLS(LS.errores, []);
  if (errs.length) {
    el.className = 'error';
    el.innerHTML = errs.length + ' operación(es) no se pudieron registrar. <button onclick="verErrores()">Ver</button>';
  } else if (cola.length) {
    el.className = 'cola';
    el.innerHTML = cola.length + ' operación(es) esperando señal para enviarse. <button onclick="procesarCola(true)">Enviar ahora</button>';
  } else if (sinSenal) {
    el.className = 'offline';
    el.textContent = 'Sin conexión: estás viendo los últimos datos guardados.';
  } else {
    el.className = '';
    el.innerHTML = '';
  }
}

/* ---------- ingreso ---------- */
function pantallaIngreso(msg) {
  $('btn-salir').style.display = 'none';
  const pideUrl = !(window.CONFIG && CONFIG.API_URL);
  app(
    '<div class="card" style="max-width:420px;margin:30px auto">' +
      '<img src="icon-192.png" class="logo" alt="">' +
      '<h2 style="text-align:center">Pedidos – Cleaning Up</h2>' +
      (msg ? '<div class="bajo" style="margin-bottom:8px">' + esc(msg) + '</div>' : '') +
      (pideUrl ? '<label>URL de la app (termina en /exec)</label><input id="l-url" value="' + esc(API_URL) + '" autocomplete="off">' : '') +
      '<label>Tu clave</label><input id="l-clave" type="password" inputmode="numeric" autocomplete="current-password">' +
      '<div class="acciones"><button class="ok" id="l-btn">Ingresar</button></div>' +
    '</div>'
  );
  $('l-btn').onclick = ingresar;
  $('l-clave').addEventListener('keydown', e => { if (e.key === 'Enter') ingresar(); });
}

async function ingresar() {
  const url = $('l-url') ? $('l-url').value.trim() : API_URL;
  const clave = $('l-clave').value.trim();
  if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) return toast('La URL tiene que empezar con https://script.google.com/ y terminar en /exec', true);
  if (!clave) return toast('Escribí tu clave.', true);
  API_URL = url; CLAVE = clave;
  $('l-btn').disabled = true;
  try {
    const d = await api('datos', {});
    localStorage.setItem(LS.url, url);
    localStorage.setItem(LS.clave, clave);
    guardarLS(LS.cache + 'datos', d);
    cargarCatalogos(d);
    $('btn-salir').style.display = '';
    irInicio();
  } catch (e) {
    CLAVE = '';
    $('l-btn').disabled = false;
    toast(e instanceof ErrRed ? 'Sin conexión: para ingresar la primera vez hace falta internet.' : e.message, true);
  }
}

function salir() {
  const cola = leerLS(LS.cola, []);
  if (cola.length && !confirm('Hay ' + cola.length + ' operación(es) sin enviar. Si salís, se van a enviar cuando vuelvas a ingresar. ¿Salir igual?')) return;
  if (!cola.length && !confirm('¿Cerrar sesión en este dispositivo?')) return;
  localStorage.removeItem(LS.clave);
  CLAVE = '';
  pantallaIngreso();
}

/* ---------- catálogos e inicio ---------- */
function cargarCatalogos(d) {
  D = d;
  $('usr').textContent = d.usuario ? '· ' + d.usuario : '';
  $('dl-productos').innerHTML = d.productos.map(p => '<option value="' + esc(p.nombre) + '">').join('');
  $('dl-servicios').innerHTML = d.servicios.map(s => '<option value="' + esc(s) + '">').join('');
  $('dl-proveedores').innerHTML = d.proveedores.map(s => '<option value="' + esc(s) + '">').join('');
}

function respDefecto() { return D && D.responsables.indexOf(D.usuario) >= 0 ? D.usuario : ''; }

async function refrescarCatalogos() {
  try { cargarCatalogos(await leer('datos', {}, 'datos')); } catch (e) {}
}

async function irInicio() {
  vista = 'inicio';
  if (!CLAVE) return pantallaIngreso();
  app('<div class="cargando">Cargando pedidos…</div>');
  try { PEDIDOS = await leer('listar', {}, 'listar'); renderInicio(); }
  catch (e) { errorPantalla(e); }
}

function errorPantalla(e) {
  if (/Clave incorrecta/.test(e.message)) { localStorage.removeItem(LS.clave); CLAVE = ''; return pantallaIngreso('La clave ya no es válida. Ingresá de nuevo.'); }
  app('<div class="card">' + esc(e.message) + '<div class="acciones"><button onclick="irInicio()">Reintentar</button></div></div>');
}

/* fecha 'dd/mm/aaaa' o 'aaaa-mm-dd' → número aaaammdd para comparar */
function fechaNum(s) {
  s = String(s || '');
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return Number(m[3]) * 10000 + Number(m[2]) * 100 + Number(m[1]);
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]);
  return 0;
}
function filtrosActivos() { return Object.keys(F).filter(k => F[k]).length; }
function setFiltro(k, v) { F[k] = String(v || '').trim(); renderInicio(); }
function limpiarFiltros() { F = { desde: '', hasta: '', servicio: '', proveedor: '', producto: '' }; renderInicio(); }

function pasaFiltros(p) {
  if (filtroTipo !== 'TODOS' && p.tipo !== filtroTipo) return false;
  if (filtroEstado === 'PENDIENTE' && p.estado !== 'PENDIENTE') return false;
  if (filtroEstado === 'CERRADOS' && (p.estado === 'PENDIENTE' || p.estado === 'ANULADO')) return false;
  const f = fechaNum(p.fecha);
  if (F.desde && f < fechaNum(F.desde)) return false;
  if (F.hasta && f > fechaNum(F.hasta)) return false;
  if (F.servicio || F.proveedor) {            // si elegís los dos, muestra pedidos de uno u otro
    const okS = F.servicio && p.tipo === 'SERVICIO' && p.destino === F.servicio;
    const okP = F.proveedor && p.tipo === 'PROVEEDOR' && p.destino === F.proveedor;
    if (!okS && !okP) return false;
  }
  if (F.producto && (p.arts || []).indexOf(F.producto) < 0) return false;
  return true;
}

function htmlFiltros() {
  const n = filtrosActivos();
  let h = '<div class="card"><div class="fila" style="justify-content:space-between">' +
    '<b style="flex:1">Filtros' + (n ? ' (' + n + ' activo' + (n > 1 ? 's' : '') + ')' : '') + '</b>' +
    '<div style="flex:0;min-width:auto;display:flex;gap:6px">' +
      (n ? '<button onclick="limpiarFiltros()">Limpiar</button>' : '') +
      '<button onclick="verFiltros=!verFiltros;renderInicio()">' + (verFiltros ? 'Ocultar' : 'Mostrar') + '</button>' +
    '</div></div>';
  if (verFiltros) {
    h += '<div class="fila">' +
        '<div><label>Desde</label><input type="date" value="' + esc(F.desde) + '" onchange="setFiltro(\'desde\',this.value)"></div>' +
        '<div><label>Hasta</label><input type="date" value="' + esc(F.hasta) + '" onchange="setFiltro(\'hasta\',this.value)"></div>' +
      '</div><div class="fila">' +
        '<div><label>Servicio</label><select onchange="setFiltro(\'servicio\',this.value)"><option value="">Todos</option>' +
          D.servicios.map(s => '<option' + (s === F.servicio ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select></div>' +
        '<div><label>Proveedor</label><select onchange="setFiltro(\'proveedor\',this.value)"><option value="">Todos</option>' +
          D.proveedores.map(s => '<option' + (s === F.proveedor ? ' selected' : '') + '>' + esc(s) + '</option>').join('') + '</select></div>' +
      '</div>' +
      '<label>Producto</label><input list="dl-productos" placeholder="Escribí para buscar" value="' + esc(F.producto) + '" onchange="setFiltro(\'producto\',this.value)" autocomplete="off">' +
      '<div class="info">Las fechas son las del pedido. Si elegís un servicio y un proveedor a la vez, se muestran los pedidos de los dos.</div>';
  }
  return h + '</div>';
}

function renderInicio() {
  const est = [['PENDIENTE', 'Pendientes'], ['CERRADOS', 'Entregados / recibidos'], ['TODOS', 'Todos']];
  const tip = [['TODOS', 'Todo'], ['SERVICIO', 'Servicios'], ['PROVEEDOR', 'Proveedores']];
  const lista = PEDIDOS.filter(pasaFiltros);
  const pendS = PEDIDOS.filter(p => p.estado === 'PENDIENTE' && p.tipo === 'SERVICIO').length;
  const pendP = PEDIDOS.filter(p => p.estado === 'PENDIENTE' && p.tipo === 'PROVEEDOR').length;
  const cola = leerLS(LS.cola, []);
  app(
    '<div class="card"><div class="fila">' +
      '<button class="prim" onclick="nuevo(\'SERVICIO\')">+ Pedido de servicio</button>' +
      '<button class="prim" onclick="nuevo(\'PROVEEDOR\')">+ Pedido a proveedor</button>' +
    '</div><div class="info" style="margin-top:10px">Pendientes: <b>' + pendS + '</b> de servicios por entregar · <b>' + pendP + '</b> de proveedores por recibir</div></div>' +
    (cola.length ? cola.map(op =>
      '<div class="card ped"><div><div class="t">' + esc(op.desc) + '</div><div class="muted">Cargado el ' + esc(op.fecha) + ' · se envía cuando haya señal</div></div>' +
      '<div><span class="badge b-ENVIAR">SIN ENVIAR</span></div></div>').join('') : '') +
    '<div class="chips">' + est.map(x => '<button class="chip' + (filtroEstado === x[0] ? ' on' : '') + '" onclick="filtroEstado=\'' + x[0] + '\';renderInicio()">' + x[1] + '</button>').join('') + '</div>' +
    '<div class="chips">' + tip.map(x => '<button class="chip' + (filtroTipo === x[0] ? ' on' : '') + '" onclick="filtroTipo=\'' + x[0] + '\';renderInicio()">' + x[1] + '</button>').join('') + '</div>' +
    htmlFiltros() +
    '<div class="muted" style="margin:0 2px 8px">' + lista.length + ' pedido' + (lista.length === 1 ? '' : 's') + '</div>' +
    (lista.length ? lista.map(p =>
      '<div class="card ped" onclick="verPedido(\'' + esc(p.id) + '\')">' +
        '<div><div class="t">' + esc(p.destino) + '</div>' +
        '<div class="muted">' + esc(p.id) + ' · ' + esc(p.fecha) + ' · ' + p.items + ' art. · ' + esc(p.responsable) +
        (p.comprobante ? ' · ' + (p.tipo === 'SERVICIO' ? 'Remito ' : 'Comp. ') + esc(p.comprobante) : '') + '</div></div>' +
        '<div style="text-align:right">' + badgeTipo(p.tipo) + '<br>' + badgeEstado(p.estado) + '</div>' +
      '</div>').join('') : '<div class="card muted">No hay pedidos con estos filtros.</div>')
  );
}

/* ---------- nuevo pedido ---------- */
function nuevo(tipo) {
  vista = 'nuevo';
  NUEVO = { tipo: tipo };
  const esS = tipo === 'SERVICIO';
  app(
    '<div class="card"><h2>' + (esS ? 'Nuevo pedido de servicio' : 'Nuevo pedido a proveedor') + '</h2>' +
    '<div class="fila">' +
      '<div><label>' + (esS ? 'Servicio / destino' : 'Proveedor') + '</label>' +
      '<input id="n-dest" list="' + (esS ? 'dl-servicios' : 'dl-proveedores') + '" placeholder="Escribí para buscar" autocomplete="off"></div>' +
      '<div><label>Responsable</label><select id="n-resp">' + opciones(D.responsables, respDefecto()) + '</select></div>' +
    '</div>' +
    '<label style="margin-top:16px">Artículos</label><div id="n-items"></div>' +
    '<button onclick="agregarItem(\'n-items\',' + (!esS) + ')">+ Agregar artículo</button>' +
    '<label>Observaciones</label><textarea id="n-obs"></textarea>' +
    '<label class="check"><input type="checkbox" id="n-cerrar"> ' +
      (esS ? 'Se entrega ahora (genera el remito y descuenta el stock)' : 'Ya se recibió (suma al stock ahora)') + '</label>' +
    '<div id="n-comp-w" style="display:none"><label>N.º de factura / remito del proveedor</label><input id="n-comp"></div>' +
    '<div class="acciones"><button class="ok" onclick="guardarNuevo()">Guardar pedido</button><button onclick="irInicio()">Cancelar</button></div>' +
    '</div>'
  );
  $('n-cerrar').onchange = function () { $('n-comp-w').style.display = (this.checked && !esS) ? 'block' : 'none'; };
  agregarItem('n-items', !esS);
}

function agregarItem(cont, conPrecio) {
  const div = document.createElement('div');
  div.className = 'item';
  div.innerHTML =
    '<div class="fila">' +
      '<input class="art" list="dl-productos" placeholder="Artículo" autocomplete="off">' +
      '<input class="cant" type="text" inputmode="decimal" placeholder="Cant.">' +
      (conPrecio ? '<input class="cant precio" type="text" inputmode="decimal" placeholder="$ unit.">' : '') +
      '<button class="x" title="Quitar">✕</button>' +
    '</div><div class="info"></div>';
  div.querySelector('.x').onclick = () => div.remove();
  const art = div.querySelector('.art');
  art.addEventListener('input', () => {
    const p = prod(art.value);
    div.querySelector('.info').innerHTML = p
      ? 'Unidad: ' + esc(p.unidad) + ' · Stock actual: <span class="' + (p.stock !== null && p.stock <= 0 ? 'bajo' : '') + '">' + (p.stock === null ? 's/d' : fmt(p.stock)) + '</span>'
      : (art.value ? '<span class="bajo">No está en el catálogo</span>' : '');
  });
  $(cont).appendChild(div);
}

function leerItems(cont) {
  const items = [], errores = [];
  $(cont).querySelectorAll('.item').forEach(div => {
    const a = div.querySelector('.art').value.trim();
    const c = div.querySelector('.cant:not(.precio)').value;
    const pr = div.querySelector('.precio');
    if (!a && !c) return;
    if (!prod(a)) errores.push('"' + a + '" no está en el catálogo');
    else if (!(num(c) > 0)) errores.push('Falta la cantidad de ' + a);
    items.push({ articulo: a, cantidad: num(c), precio: pr && pr.value !== '' ? num(pr.value) : '' });
  });
  return { items: items, errores: errores };
}

async function guardarNuevo() {
  const esS = NUEVO.tipo === 'SERVICIO';
  const dest = $('n-dest').value.trim();
  const lista = esS ? D.servicios : D.proveedores;
  if (lista.indexOf(dest) < 0) return toast('Elegí un ' + (esS ? 'servicio' : 'proveedor') + ' de la lista.', true);
  if (!$('n-resp').value) return toast('Elegí el responsable.', true);
  const r = leerItems('n-items');
  if (r.errores.length) return toast(r.errores[0], true);
  if (!r.items.length) return toast('Cargá al menos un artículo.', true);
  const cerrar = $('n-cerrar').checked;
  if (cerrar && esS && !confirm('Se va a generar el remito y descontar el stock. ¿Confirmás?')) return;
  const payload = {
    tipo: NUEVO.tipo, destino: dest, responsable: $('n-resp').value, obs: $('n-obs').value,
    items: r.items, cerrarAhora: cerrar, comprobante: cerrar && !esS ? $('n-comp').value : ''
  };
  const desc = (esS ? 'Pedido de servicio' : 'Pedido a proveedor') + ' – ' + dest + ' (' + r.items.length + ' art.)' + (cerrar ? (esS ? ' · entregado' : ' · recibido') : '');
  bloquear(true);
  try {
    const res = await escribir('crear', payload, desc);
    if (!res.online) { toast('Guardado sin señal. Se envía solo cuando vuelva la conexión.'); irInicio(); return; }
    toast('Pedido ' + res.r.id + ' guardado' + (res.r.remito ? ' · Remito ' + res.r.remito : ''));
    refrescarCatalogos();
    if (res.r.remito) verRemito(res.r.remito); else verPedido(res.r.id);
  } catch (e) { toast(e.message, true); bloquear(false); }
}

/* ---------- detalle / cierre ---------- */
async function verPedido(id) {
  vista = 'pedido';
  app('<div class="cargando">Cargando pedido…</div>');
  try { ACTUAL = await leer('detalle', { id: id }, 'detalle_' + id); renderPedido(); }
  catch (e) { errorPantalla(e); }
}

function renderPedido() {
  const p = ACTUAL, esS = p.tipo === 'SERVICIO', pend = p.estado === 'PENDIENTE';
  let html = '<div class="card"><div class="fila" style="justify-content:space-between"><h2 style="margin:0">' + esc(p.destino) + '</h2>' +
    '<div style="flex:0;text-align:right;min-width:auto">' + badgeTipo(p.tipo) + ' ' + badgeEstado(p.estado) + '</div></div>' +
    '<div class="muted" style="margin-top:6px">' + esc(p.id) + ' · pedido el ' + esc(p.fecha) + ' · responsable ' + esc(p.responsable) +
    (p.cierre ? ' · cerrado el ' + esc(p.cierre) : '') + (p.comprobante ? ' · ' + (esS ? 'Remito ' : 'Comp. ') + esc(p.comprobante) : '') + '</div>' +
    (p.obs ? '<div class="info" style="margin-top:6px">' + esc(p.obs) + '</div>' : '') + '</div>';

  if (pend) {
    html += '<div class="card"><h2>' + (esS ? 'Preparar y entregar' : 'Recibir mercadería') + '</h2>' +
      '<div class="info" style="margin-bottom:8px">Cargá lo que realmente ' + (esS ? 'sale del depósito' : 'llegó') + '. Si algo no ' + (esS ? 'se entrega' : 'vino') + ', poné 0.</div>' +
      '<table><tr><th>Artículo</th><th>Pedido</th><th>' + (esS ? 'Entrega' : 'Recibido') + '</th>' + (esS ? '<th>Stock</th>' : '<th>$ unit.</th>') + '</tr>' +
      p.items.map(it =>
        '<tr><td>' + esc(it.articulo) + '<div class="info">' + esc(it.unidad) + '</div></td><td>' + fmt(it.pedida) + '</td>' +
        '<td><input class="c-cant" data-fila="' + it.fila + '" inputmode="decimal" value="' + it.pedida + '" style="max-width:90px"></td>' +
        (esS ? '<td class="' + (it.stock !== null && it.stock < it.pedida ? 'bajo' : '') + '">' + (it.stock === null ? 's/d' : fmt(it.stock)) + '</td>'
             : '<td><input class="c-precio" data-fila="' + it.fila + '" inputmode="decimal" value="' + (it.precio === '' ? '' : it.precio) + '" style="max-width:100px"></td>') +
        '</tr>').join('') + '</table>' +
      '<label style="margin-top:14px">Artículos agregados que no estaban en el pedido</label><div id="c-extras"></div>' +
      '<button onclick="agregarItem(\'c-extras\',' + (!esS) + ')">+ Agregar artículo</button>' +
      '<div class="fila"><div><label>Responsable</label><select id="c-resp">' + opciones(D.responsables, p.responsable) + '</select></div>' +
      (esS ? '' : '<div><label>N.º de factura / remito del proveedor</label><input id="c-comp"></div>') + '</div>' +
      '<label>Observaciones</label><textarea id="c-obs"></textarea>' +
      '<label class="check"><input type="checkbox" id="c-falt" checked> Si falta algo, crear un pedido nuevo con lo faltante</label>' +
      '<div class="acciones"><button class="ok" onclick="cerrarPedido()">' + (esS ? 'Confirmar entrega y generar remito' : 'Confirmar recepción') + '</button>' +
      '<button class="peligro" onclick="anular()">Anular pedido</button><button onclick="irInicio()">Volver</button></div></div>';
  } else {
    html += '<div class="card"><table><tr><th>Artículo</th><th>Unidad</th><th>Pedido</th><th>' + (esS ? 'Entregado' : 'Recibido') + '</th>' + (esS ? '' : '<th>$ unit.</th>') + '</tr>' +
      p.items.map(it => '<tr><td>' + esc(it.articulo) + '</td><td>' + esc(it.unidad) + '</td><td>' + fmt(it.pedida) + '</td><td>' + fmt(it.entregada) + '</td>' +
        (esS ? '' : '<td>' + fmt(it.precio) + '</td>') + '</tr>').join('') + '</table>' +
      '<div class="acciones">' + (esS && p.comprobante ? '<button class="prim" onclick="verRemito(\'' + esc(p.comprobante) + '\')">Ver / imprimir remito</button>' : '') +
      '<button onclick="irInicio()">Volver</button></div></div>';
  }
  app(html);
}

async function cerrarPedido() {
  const p = ACTUAL, esS = p.tipo === 'SERVICIO';
  const cantidades = {}, precios = {};
  let error = '';
  document.querySelectorAll('.c-cant').forEach(i => {
    const v = i.value.trim() === '' ? 0 : num(i.value);
    if (isNaN(v) || v < 0) error = 'Hay una cantidad inválida.';
    cantidades[i.dataset.fila] = v;
  });
  document.querySelectorAll('.c-precio').forEach(i => { if (i.value.trim() !== '') precios[i.dataset.fila] = num(i.value); });
  const ex = leerItems('c-extras');
  if (error) return toast(error, true);
  if (ex.errores.length) return toast(ex.errores[0], true);
  if (!$('c-resp').value) return toast('Elegí el responsable.', true);
  if (!confirm(esS ? '¿Generar el remito y descontar del stock?' : '¿Registrar la entrada al stock?')) return;
  const datos = {
    cantidades: cantidades, precios: precios, extras: ex.items, responsable: $('c-resp').value,
    comprobante: esS ? '' : $('c-comp').value, obs: $('c-obs').value, generarFaltante: $('c-falt').checked
  };
  bloquear(true);
  try {
    const res = await escribir('cerrar', { id: p.id, datos: datos }, (esS ? 'Entrega ' : 'Recepción ') + p.id + ' – ' + p.destino);
    if (!res.online) { toast('Guardado sin señal. Se envía solo cuando vuelva la conexión.'); irInicio(); return; }
    const r = res.r;
    toast(r.estado + (r.remito ? ' · Remito ' + r.remito : '') + (r.nuevoId ? ' · Faltante en ' + r.nuevoId : ''));
    refrescarCatalogos();
    if (r.remito) verRemito(r.remito); else verPedido(p.id);
  } catch (e) { toast(e.message, true); bloquear(false); }
}

async function anular() {
  const motivo = prompt('Motivo de la anulación (opcional):');
  if (motivo === null) return;
  bloquear(true);
  try {
    const res = await escribir('anular', { id: ACTUAL.id, motivo: motivo }, 'Anular pedido ' + ACTUAL.id + ' – ' + ACTUAL.destino);
    if (!res.online) { toast('Guardado sin señal. Se envía cuando vuelva la conexión.'); irInicio(); return; }
    toast('Pedido anulado');
    verPedido(ACTUAL.id);
  } catch (e) { toast(e.message, true); bloquear(false); }
}

/* ---------- remito imprimible ---------- */
async function verRemito(nro) {
  vista = 'remito';
  app('<div class="cargando">Cargando remito…</div>');
  let r;
  try { r = await leer('remito', { nro: nro }, 'remito_' + nro); }
  catch (e) { return errorPantalla(e); }
  const filas = r.items.map((it, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(it.articulo) + '</td><td>' + esc(it.unidad) + '</td><td>' + fmt(it.cantidad) + '</td></tr>');
  for (let i = r.items.length; i < 15; i++) filas.push('<tr><td>' + (i + 1) + '</td><td>&nbsp;</td><td></td><td></td></tr>');
  app(
    '<div class="acciones noprint" style="margin:0 0 12px"><button class="prim" onclick="window.print()">Imprimir</button><button onclick="irInicio()">Volver</button>' +
    (!r.anulado && r.tipo === 'ENTREGA' ? '<button class="peligro" onclick="anularRemito(\'' + esc(r.nro) + '\')">Anular remito</button>' : '') + '</div>' +
    '<div class="remito">' +
      (r.anulado ? '<div style="border:3px solid #c0392b;color:#c0392b;font-weight:800;font-size:22px;text-align:center;padding:6px;margin-bottom:12px">REMITO ANULADO</div>' : '') +
      '<div class="enc"><div><div class="marca">CLEANING UP</div><div style="margin-top:6px;font-weight:700">' + esc(r.tipo) + '</div></div>' +
      '<div class="nro">REMITO<br>N.º <b>' + esc(r.nro) + '</b><br>Fecha: ' + esc(r.fecha) + '</div></div>' +
      '<table style="margin-bottom:12px"><tr><th>Servicio / destino</th><th>Responsable</th></tr><tr><td>' + esc(r.destino) + '</td><td>' + esc(r.responsable) + '</td></tr></table>' +
      '<table><tr><th style="width:40px">N.º</th><th>Artículo</th><th style="width:90px">Unidad</th><th style="width:90px">Cantidad</th></tr>' + filas.join('') + '</table>' +
      '<div class="firmas">' +
        '<div><b>ENTREGA</b><br>Firma<br><span class="lin">Aclaración:</span><span class="lin">DNI:</span></div>' +
        '<div><b>RECIBE</b><br>Firma<br><span class="lin">Aclaración:</span><span class="lin">DNI:</span></div>' +
        '<div><b>CONFORMIDAD<br>RESPONSABLE DEL LUGAR</b><br>Firma<br><span class="lin">Aclaración:</span><span class="lin">DNI:</span></div>' +
      '</div>' +
    '</div>'
  );
}

async function anularRemito(nro) {
  const motivo = prompt('Motivo de la anulación del remito ' + nro + ' (ej.: prueba, error de carga):');
  if (motivo === null) return;
  if (!confirm('Se va a registrar la devolución de todo el remito ' + nro + ' y el stock vuelve a como estaba. ¿Confirmás?')) return;
  bloquear(true);
  try {
    const res = await escribir('anularRemito', { nro: nro, motivo: motivo }, 'Anular remito ' + nro);
    if (!res.online) { toast('Guardado sin señal. Se envía cuando vuelva la conexión.'); irInicio(); return; }
    toast('Remito ' + nro + ' anulado');
    refrescarCatalogos();
    verRemito(nro);
  } catch (e) { toast(e.message, true); bloquear(false); }
}

/* ---------- operaciones con error ---------- */
function verErrores() {
  vista = 'errores';
  const errs = leerLS(LS.errores, []);
  app(
    '<div class="card"><h2>Operaciones no registradas</h2>' +
    '<div class="info" style="margin-bottom:10px">El servidor las rechazó (por ejemplo, el pedido ya estaba entregado). Revisalas y cargalas de nuevo si hace falta.</div>' +
    (errs.length ? errs.map((op, i) =>
      '<div class="item"><b>' + esc(op.desc) + '</b><div class="info">Cargada el ' + esc(op.fecha) + '</div>' +
      '<div class="bajo" style="margin-top:4px">' + esc(op.error) + '</div>' +
      '<div class="acciones"><button onclick="descartarError(' + i + ')">Descartar</button></div></div>').join('') : '<div class="muted">No hay operaciones con error.</div>') +
    '<div class="acciones"><button onclick="irInicio()">Volver</button></div></div>'
  );
}
function descartarError(i) {
  const errs = leerLS(LS.errores, []);
  errs.splice(i, 1);
  guardarLS(LS.errores, errs);
  pintarEstado();
  verErrores();
}

/* ---------- arranque ---------- */
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  instalador = e;
  $('btn-instalar').style.display = '';
});
window.addEventListener('appinstalled', () => { $('btn-instalar').style.display = 'none'; toast('App instalada'); });
window.addEventListener('online', () => procesarCola(false));

async function init() {
  $('btn-inicio').onclick = irInicio;
  $('btn-salir').onclick = salir;
  $('btn-instalar').onclick = async () => {
    if (!instalador) return;
    instalador.prompt();
    await instalador.userChoice;
    instalador = null;
    $('btn-instalar').style.display = 'none';
  };
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  pintarEstado();
  setInterval(() => { if (CLAVE) procesarCola(false); }, 60000);
  if (!API_URL || !CLAVE) return pantallaIngreso();
  $('btn-salir').style.display = '';
  try {
    cargarCatalogos(await leer('datos', {}, 'datos'));
  } catch (e) {
    return errorPantalla(e);
  }
  irInicio();
  procesarCola(false);
}

init();
