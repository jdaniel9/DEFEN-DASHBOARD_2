// ================================================================
// armamento-envios.js — Envíos que SALEN de un rastrillo
//   · A otro rastrillo: start_weapon_storage_transfer (EN TRÁNSITO,
//     se confirma en la pestaña "En tránsito").
//   · A un proyecto: abre el acta de entrega con las armas elegidas,
//     porque el proyecto necesita responsable, puesto y acta.
// ================================================================
const ENVIO_RASTRILLOS = [
    { clave: 'GUAYAS', texto: 'GUAYAS · Guayaquil / Matriz' },
    { clave: 'MANABI', texto: 'MANABÍ · Manta / Sucursal' },
    { clave: 'PICHINCHA', texto: 'PICHINCHA · Quito / Sucursal' }
];
const ENVIO_MAX_ARMAS_ACTA = 20;
let envioSolicitudId = '';
let envioSeleccion = new Set();

function envioClave(provincia) { return normalizarTexto(provincia).toUpperCase(); }
function envioNombreRastrillo(clave) { return ENVIO_RASTRILLOS.find(r => r.clave === clave)?.texto || clave; }
function envioArmasDisponibles() {
    return (armamentoDetalle || []).filter(a => normalizarTexto(a.estado) === 'rastrillo' && !a.idMantenimientoActual && a.provincia && a.serie && a.idArma);
}
function envioArmasOrigen() {
    const origen = document.getElementById('envio-origen')?.value || '';
    return envioArmasDisponibles().filter(a => envioClave(a.provincia) === origen)
        .sort((a, b) => String(a.ubicacion).localeCompare(String(b.ubicacion), 'es', { numeric: true }) || String(a.serie).localeCompare(String(b.serie)));
}
function envioArmasVisibles() {
    const q = normalizarTexto(document.getElementById('envio-buscar')?.value || '');
    return envioArmasOrigen().filter(a => !q || [a.serie, a.codigoArma, a.tipo, a.marca, a.ubicacion].some(v => normalizarTexto(v).includes(q)));
}
function envioEsProyecto() { return document.getElementById('envio-tipo')?.value === 'PROYECTO'; }

function asegurarPestanaEnvio() {
    const tabTransito = document.getElementById('acta-tab-transito'), vistaTransito = document.getElementById('acta-vista-transito');
    if (!tabTransito || !vistaTransito || document.getElementById('acta-tab-envio')) return;
    const boton = document.createElement('button');
    boton.id = 'acta-tab-envio'; boton.textContent = '📦 Enviar desde rastrillo'; boton.onclick = () => mostrarPestanaActas('envio');
    tabTransito.before(boton);
    const vista = document.createElement('div');
    vista.id = 'acta-vista-envio'; vista.style.cssText = 'display:none;overflow:auto;padding:16px 18px';
    vista.innerHTML = `
      <div class="acta-card">
        <div class="acta-grid3">
          <div><label class="acta-label" for="envio-origen">Rastrillo de origen</label><select id="envio-origen" class="acta-input" onchange="envioCambiarOrigen()"></select></div>
          <div><label class="acta-label" for="envio-tipo">Enviar a</label><select id="envio-tipo" class="acta-input" onchange="envioActualizar()"><option value="RASTRILLO">OTRO RASTRILLO</option><option value="PROYECTO">UN PROYECTO</option></select></div>
          <div id="envio-destino-wrap"><label class="acta-label" for="envio-destino">Rastrillo de destino</label><select id="envio-destino" class="acta-input"></select></div>
        </div>
        <div id="envio-datos-rastrillo">
          <div class="acta-grid3" style="margin-top:10px">
            <div><label class="acta-label" for="envio-fecha">Fecha de envío</label><input id="envio-fecha" type="date" class="acta-input"></div>
            <div style="grid-column:span 2"><label class="acta-label" for="envio-guia">Guía de movilización (PDF · máximo 10 MB)</label><input id="envio-guia" type="file" accept="application/pdf,.pdf" class="acta-input"></div>
          </div>
          <div style="margin-top:10px"><label class="acta-label" for="envio-observacion">Observación</label><textarea id="envio-observacion" class="acta-input" maxlength="500" rows="2" placeholder="Motivo o detalle del envío"></textarea></div>
          <p class="acta-help"><b>Administrador:</b> puede enviar sin guía; el movimiento quedará marcado como GUÍA PENDIENTE. Para Operaciones el PDF es obligatorio.</p>
        </div>
        <p id="envio-ayuda-proyecto" class="acta-help" style="display:none">Al continuar se abre el acta de entrega con estas armas ya cargadas. Allí eliges el proyecto, el puesto y la persona que recibe. Máximo ${ENVIO_MAX_ARMAS_ACTA} armas por acta.</p>
      </div>
      <h3 class="acta-section">ARMAS EN EL RASTRILLO DE ORIGEN</h3>
      <div class="acta-card">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
          <input id="envio-buscar" class="acta-input" style="flex:1;min-width:190px" placeholder="Buscar por serie, tipo, marca o bloque…" aria-label="Buscar armas" oninput="envioRenderArmas()">
          <span id="envio-contador" style="font-size:10px;font-weight:900;color:#475569"></span>
          <button type="button" onclick="envioSeleccionarVisibles()" style="border:0;border-radius:7px;background:#e2e8f0;color:#334155;padding:6px 9px;font-size:9px;font-weight:900;cursor:pointer">Marcar / desmarcar visibles</button>
        </div>
        <div id="envio-armas" style="max-height:300px;overflow:auto"></div>
      </div>
      <button id="envio-btn" type="button" onclick="envioContinuar()" style="width:100%;margin-top:12px;border:0;border-radius:10px;background:#0f172a;color:white;padding:11px;font-size:11px;font-weight:900;cursor:pointer"></button>`;
    vistaTransito.before(vista);
}

function prepararFormularioEnvio() {
    const select = document.getElementById('envio-origen');
    if (!select) return;
    const conteo = new Map();
    envioArmasDisponibles().forEach(a => conteo.set(envioClave(a.provincia), (conteo.get(envioClave(a.provincia)) || 0) + 1));
    const anterior = select.value;
    select.innerHTML = '<option value="">Selecciona el origen</option>' + [...conteo.keys()].sort()
        .map(c => `<option value="${escAttr(c)}">${escHtml(envioNombreRastrillo(c))} (${conteo.get(c)})</option>`).join('');
    if (conteo.has(anterior)) select.value = anterior;
    const fecha = document.getElementById('envio-fecha');
    if (!fecha.value) fecha.value = fechaISOHoy();
    if (!envioSolicitudId) envioSolicitudId = nuevoIdSolicitudActa();
    const vigentes = new Set(envioArmasOrigen().map(a => a.idArma));
    envioSeleccion = new Set([...envioSeleccion].filter(id => vigentes.has(id)));
    envioActualizar();
}
function envioCambiarOrigen() {
    envioSeleccion = new Set();
    document.getElementById('envio-buscar').value = '';
    envioActualizar();
}
function envioActualizar() {
    const origen = document.getElementById('envio-origen').value, destino = document.getElementById('envio-destino'), anterior = destino.value;
    destino.innerHTML = '<option value="">Selecciona destino</option>' + ENVIO_RASTRILLOS.filter(r => r.clave !== origen)
        .map(r => `<option value="${r.clave}">${r.texto}</option>`).join('');
    if (anterior !== origen) destino.value = anterior;
    const proyecto = envioEsProyecto();
    document.getElementById('envio-destino-wrap').style.display = proyecto ? 'none' : '';
    document.getElementById('envio-datos-rastrillo').style.display = proyecto ? 'none' : '';
    document.getElementById('envio-ayuda-proyecto').style.display = proyecto ? '' : 'none';
    document.getElementById('envio-btn').textContent = proyecto ? '📄 Continuar al acta de entrega' : '📦 Enviar al rastrillo de destino';
    envioRenderArmas();
}
function envioRenderArmas() {
    const origen = document.getElementById('envio-origen').value, visibles = envioArmasVisibles();
    document.getElementById('envio-contador').textContent = `${envioSeleccion.size} de ${envioArmasOrigen().length} seleccionada(s)`;
    document.getElementById('envio-armas').innerHTML = visibles.map(a => `
        <label style="display:flex;align-items:center;gap:9px;padding:8px;border-bottom:1px solid #f1f5f9;cursor:pointer;font-size:10px;color:#334155">
          <input type="checkbox" ${envioSeleccion.has(a.idArma) ? 'checked' : ''} onchange="envioAlternar('${escAttr(a.idArma)}',this.checked)">
          <span><b>${escHtml(a.serie)}</b> · ${escHtml(a.tipo)} · ${escHtml(a.marca)}${a.bloqueadaAsignacion ? ' · <b style="color:#b91c1c">BLOQUEADA PARA ASIGNACIÓN</b>' : ''}<br><span style="color:#64748b">${escHtml(a.ubicacion || 'Sin bloque')}</span></span>
        </label>`).join('')
        || `<p style="font-size:10px;color:#64748b">${origen ? 'No hay armas que coincidan.' : 'Selecciona el rastrillo de origen.'}</p>`;
}
function envioAlternar(id, marcada) {
    if (marcada) envioSeleccion.add(id); else envioSeleccion.delete(id);
    document.getElementById('envio-contador').textContent = `${envioSeleccion.size} de ${envioArmasOrigen().length} seleccionada(s)`;
}
function envioSeleccionarVisibles() {
    const ids = envioArmasVisibles().map(a => a.idArma), todas = ids.length && ids.every(id => envioSeleccion.has(id));
    ids.forEach(id => todas ? envioSeleccion.delete(id) : envioSeleccion.add(id));
    envioRenderArmas();
}

async function envioContinuar() {
    const armas = envioArmasOrigen().filter(a => envioSeleccion.has(a.idArma));
    if (!document.getElementById('envio-origen').value) return alert('Selecciona el rastrillo de origen.');
    if (!armas.length) return alert('Selecciona al menos un arma.');
    return envioEsProyecto() ? envioAbrirActa(armas) : envioARastrillo(armas);
}

async function envioAbrirActa(armas) {
    if (armas.length > ENVIO_MAX_ARMAS_ACTA) return alert(`Un acta admite hasta ${ENVIO_MAX_ARMAS_ACTA} armas. Seleccionaste ${armas.length}.`);
    const bloqueada = armas.find(a => a.bloqueadaAsignacion);
    if (bloqueada) return alert(`El arma ${bloqueada.serie} está bloqueada para asignación y no puede ir a un proyecto. Sí puedes enviarla a otro rastrillo.`);
    await abrirGeneradorActa();
    if (armas.length > 1) {
        document.querySelector('input[name="acta-cantidad-armas"][value="varias"]').checked = true;
        document.getElementById('acta-cantidad').value = String(armas.length);
        actasV3CantidadArmas();
    }
    armas.forEach((a, i) => actasV3ElegirArma(i, a));
}

async function envioARastrillo(armas) {
    const destino = document.getElementById('envio-destino').value, fecha = document.getElementById('envio-fecha').value;
    const archivo = document.getElementById('envio-guia').files?.[0], observacion = document.getElementById('envio-observacion').value.trim();
    if (!destino) return alert('Selecciona el rastrillo de destino.');
    if (!fecha) return alert('Selecciona la fecha de envío.');
    if (armas.length > 100) return alert('Máximo 100 armas por envío.');
    if (!archivo && rolActual() !== 'admin') return alert('La guía PDF es obligatoria para enviar armamento.');
    if (archivo && (!archivo.name.toLowerCase().endsWith('.pdf') || (archivo.type && archivo.type !== 'application/pdf'))) return alert('La guía debe estar en formato PDF.');
    if (archivo && archivo.size > 10 * 1024 * 1024) return alert('La guía PDF no puede superar 10 MB.');
    const origenTexto = envioNombreRastrillo(document.getElementById('envio-origen').value), destinoTexto = envioNombreRastrillo(destino);
    const avisoFecha = fecha !== fechaISOHoy() ? `\n\nATENCIÓN: la fecha de envío (${fecha}) no es la de hoy.` : '';
    if (!confirm(`¿Enviar ${armas.length} arma(s)?\n\nDe: ${origenTexto}\nA: ${destinoTexto}\n\nQuedarán EN TRÁNSITO hasta que confirmes su llegada.${avisoFecha}${archivo ? '' : '\n\nSIN GUÍA: quedará marcado como GUÍA PENDIENTE.'}`)) return;
    const boton = document.getElementById('envio-btn');
    let enviado = false;
    try {
        boton.disabled = true;
        progresoActa(archivo ? 'Subiendo guía y registrando el envío…' : 'Registrando el envío…', 35);
        const carga = archivo ? await supabaseSubirGuiaArmamento(archivo, envioSolicitudId, 'transfers') : null;
        const r = await supabaseEnviarEntreRastrillos({
            request_id: envioSolicitudId, weapon_ids: armas.map(a => a.idArma), destination: destino,
            effective_at: `${fecha}T12:00:00-05:00`, guide_storage_path: carga?.path || null,
            observation: observacion || `ENVIO A RASTRILLO ${destino}`
        });
        if (!r?.ok) throw new Error(r?.mensaje || 'No se pudo registrar el envío.');
        enviado = true;
        envioSolicitudId = ''; envioSeleccion = new Set();
        ['envio-guia', 'envio-observacion', 'envio-fecha'].forEach(id => { document.getElementById(id).value = ''; });
        progresoActa('Envío registrado.', 100);
        alert(`${r.weapon_count} arma(s) quedaron EN TRÁNSITO hacia ${destinoTexto}.\nLote: ${r.batch_code}`);
        if (typeof cargarDatos === 'function') await cargarDatos();
        invalidarWorkspaceArmamentoSupabase(); invalidarWorkspaceDespachoArmamentoSupabase();
        await cargarWorkspaceArmamentoSupabase(true);
        if (typeof renderTablaArmamento === 'function') renderTablaArmamento();
        mostrarPestanaActas('transito');
    } catch (e) {
        alert(enviado ? `El envío SÍ se registró, pero no se pudo actualizar la pantalla. Recarga la página.\n\n${e.message || e}` : (e.message || String(e)));
    } finally {
        boton.disabled = false;
        setTimeout(cerrarProgresoActa, 350);
    }
}

// Acceso desde el menú de Armamento y desde el botón "Enviar" de cada arma.
async function abrirEnvioDesdeRastrillo(serieCodificada = '') {
    if (!usuarioPuedeGenerarActas()) return alert('No tienes permiso para enviar armamento.');
    await abrirGeneradorActa();
    if (!document.getElementById('acta-tab-envio')) return;
    mostrarPestanaActas('envio');
    const serie = decodeURIComponent(serieCodificada), arma = serie && envioArmasDisponibles().find(a => String(a.serie) === serie);
    if (!arma) return;
    document.getElementById('envio-origen').value = envioClave(arma.provincia);
    envioCambiarOrigen();
    envioSeleccion.add(arma.idArma);
    document.getElementById('envio-buscar').value = arma.serie;
    envioRenderArmas();
}
