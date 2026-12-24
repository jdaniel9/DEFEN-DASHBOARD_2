// ================================================================
// supabase.js — Cliente REST, sesión y adaptador temporal del dashboard
// ================================================================

const SUPABASE_REFRESH_TOKEN_KEY = 'defen_supabase_refresh_token';
const SUPABASE_EXPIRES_AT_KEY = 'defen_supabase_expires_at';

function backendUsaSupabase() {
    return typeof BACKEND_PROVIDER !== 'undefined' && BACKEND_PROVIDER === 'supabase';
}

function supabaseHeaders(token = '', json = false) {
    const headers = { apikey: SUPABASE_PUBLISHABLE_KEY };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (json) headers['Content-Type'] = 'application/json';
    return headers;
}

async function supabasePeticion(ruta, opciones = {}) {
    if (!/^\/(?:auth|rest|storage|functions)\/v1\/[A-Za-z0-9_?=&.,%+\/-]*$/.test(String(ruta||''))) throw new Error('RUTA DE API NO PERMITIDA.');
    const metodo=String(opciones.method||'GET').toUpperCase();
    if (!['GET','POST','PATCH','DELETE'].includes(metodo)) throw new Error('MÉTODO HTTP NO PERMITIDO.');
    if (String(ruta).startsWith('/storage/v1/') && metodo!=='GET') DefenSecurity.rateLimit('storage:mutation',20,60);
    const respuesta = await fetch(`${SUPABASE_URL}${ruta}`, opciones);
    const texto = await respuesta.text();
    let cuerpo = null;
    try { cuerpo = texto ? JSON.parse(texto) : null; } catch (_) { cuerpo = texto; }
    if (!respuesta.ok) {
        const detalleError = typeof cuerpo?.error === 'string' ? cuerpo.error : '';
        const error = new Error(cuerpo?.message || cuerpo?.msg || cuerpo?.error_description || detalleError || `Supabase respondió HTTP ${respuesta.status}.`);
        error.status = respuesta.status;
        error.codigo = cuerpo?.code || '';
        throw error;
    }
    return cuerpo;
}

async function supabaseObtenerPerfil(token, userId) {
    DefenSecurity.rateLimit('rpc:get_my_profile_security',30,60);
    const perfil = await supabasePeticion('/rest/v1/rpc/get_my_profile_security', {
        method:'POST',headers:supabaseHeaders(token,true),body:'{}'
    });
    if (!perfil || perfil.id !== userId) throw new Error('No se encontró el perfil interno del usuario.');
    if (!perfil.active) throw new Error('El usuario está desactivado.');
    return perfil;
}

async function supabaseIniciarSesion(usuario, password, departamento) {
    const username = String(usuario || '').trim().toLowerCase();
    DefenSecurity.rateLimit('auth:login',5,300);
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error('EL USUARIO NO TIENE UN FORMATO VÁLIDO.');
    if (typeof password!=='string' || password.length<8 || password.length>128) throw new Error('LA CONTRASEÑA NO TIENE UNA LONGITUD VÁLIDA.');
    if (departamento && !/^[a-z_]{3,40}$/.test(String(departamento))) throw new Error('EL DEPARTAMENTO NO ES VÁLIDO.');
    const auth = await supabasePeticion('/auth/v1/token?grant_type=password', {
        method: 'POST',
        headers: supabaseHeaders('', true),
        body: JSON.stringify({
            email: `${username}@${SUPABASE_INTERNAL_AUTH_DOMAIN}`,
            password
        })
    });

    try {
        const perfil = await supabaseObtenerPerfil(auth.access_token, auth.user.id);
        if (departamento && perfil.role_code !== departamento) {
            throw new Error('El usuario no pertenece al departamento seleccionado.');
        }
        return {
            ok: true,
            nombre: perfil.full_name,
            usuario: perfil.username,
            rol: perfil.role_code,
            token: auth.access_token,
            permisos: Array.isArray(perfil.permissions) ? perfil.permissions : null,
            refreshToken: auth.refresh_token,
            expiresAt: Number(auth.expires_at || 0)
        };
    } catch (error) {
        supabaseCerrarSesionRemota(auth.access_token);
        throw error;
    }
}

async function supabaseRenovarSesion() {
    const refreshToken = sessionStorage.getItem(SUPABASE_REFRESH_TOKEN_KEY) || '';
    if (!refreshToken) throw new Error('La sesión no puede renovarse.');
    const auth = await supabasePeticion('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        headers: supabaseHeaders('', true),
        body: JSON.stringify({ refresh_token: refreshToken })
    });
    sessionStorage.setItem('defen_auth_token', auth.access_token);
    sessionStorage.setItem(SUPABASE_REFRESH_TOKEN_KEY, auth.refresh_token || refreshToken);
    sessionStorage.setItem(SUPABASE_EXPIRES_AT_KEY, String(Number(auth.expires_at || 0)));
    return auth.access_token;
}

async function supabaseTokenVigente() {
    const token = sessionStorage.getItem('defen_auth_token') || '';
    const expiresAt = Number(sessionStorage.getItem(SUPABASE_EXPIRES_AT_KEY) || 0);
    const ahora = Math.floor(Date.now() / 1000);
    if (token && expiresAt > ahora + 60) return token;
    return supabaseRenovarSesion();
}

async function supabaseRestaurarSesion() {
    try {
        const token = await supabaseTokenVigente();
        const usuario = sessionStorage.getItem('defen_auth_usuario') || '';
        if (!token || !usuario) return false;
        return true;
    } catch (_) {
        return false;
    }
}

function supabaseCerrarSesionRemota(token) {
    if (!token) return;
    fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST',
        headers: supabaseHeaders(token)
    }).catch(() => {});
}

async function supabaseRpc(nombre, payload = {}) {
    DefenSecurity.rpc(nombre,payload);
    let token = await supabaseTokenVigente();
    try {
        return await supabasePeticion(`/rest/v1/rpc/${nombre}`, {
            method: 'POST',
            headers: supabaseHeaders(token, true),
            body: JSON.stringify(payload)
        });
    } catch (error) {
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return supabasePeticion(`/rest/v1/rpc/${nombre}`, {
            method: 'POST',
            headers: supabaseHeaders(token, true),
            body: JSON.stringify(payload)
        });
    }
}

async function supabaseCargarRadiosDetalle() {
    const workspace=await supabaseRpc('get_radio_management_workspace');
    return (Array.isArray(workspace?.radios) ? workspace.radios : []).map(radio => ({
        id: radio.id || '',
        provinciaId: radio.province_id == null ? '' : String(radio.province_id),
        proyectoId: radio.project_id || '',
        puestoId: radio.post_id || '',
        provincia: String(radio.province || '').toUpperCase().trim(),
        proyecto: radio.project || '',
        puesto: radio.post || '',
        modelo: radio.model || '',
        serie: radio.serial_number || '',
        chip: radio.chip_number || '',
        cuenta: radio.account_number || '',
        tipoAsignacion: radio.assignment_type || (radio.post_id ? 'PUESTO' : 'OTROS'),
        estado: radio.state || '',
        observacion: radio.observation || '',
        actualizado: radio.updated_at || ''
    }));
}

function agruparNovedadesSupabase(novedades) {
    const ingresos = [];
    const salidas = [];
    const faltasMap = new Map();
    (novedades || []).forEach(n => {
        const base = {
            puesto: n.post || '', nombre: n.full_name || '', fecha: n.date || '',
            proyecto: n.project || '', provincia: n.province || ''
        };
        if (n.type === 'INGRESO') ingresos.push(base);
        else if (n.type === 'SALIDA') salidas.push(base);
        else if (n.type === 'FALTA_INJUSTIFICADA' || n.type === 'FALTA_JUSTIFICADA') {
            const key = `${n.assignment_id || ''}|${n.full_name || ''}`;
            if (!faltasMap.has(key)) faltasMap.set(key, { ...base, diasInjustificados: [], diasJustificados: [] });
            const dia = Number(String(n.date || '').slice(8, 10));
            if (n.type === 'FALTA_INJUSTIFICADA') faltasMap.get(key).diasInjustificados.push(dia);
            else faltasMap.get(key).diasJustificados.push(dia);
        }
    });
    return { ingresos, salidas, faltas: [...faltasMap.values()] };
}

function adaptarSnapshotSupabase(snapshot, directorio = null, coberturasMapa = null, tomaListaMapa = null) {
    if (!snapshot || snapshot.schema_version !== 2) throw new Error('Supabase devolvió un contrato de dashboard incompatible.');
    const salida = {
        __meta__: {
            tipo: 'dashboard', version: 8, backend: 'supabase',
            generadoEn: snapshot.generated_at, duracionServidorMs: null
        },
        __armamento__: {
            global: Number(snapshot.weapon_summary?.global) || 0,
            enCampo: Number(snapshot.weapon_summary?.en_campo) || 0,
            enTransito: Number(snapshot.weapon_summary?.en_transito) || 0,
            rastrillo: Number(snapshot.weapon_summary?.rastrillo) || 0,
            perdida: Number(snapshot.weapon_summary?.perdida_robada) || 0,
            confiscada: Number(snapshot.weapon_summary?.confiscada) || 0
        },
        __puestos__: [],
        __asistencia__: {},
        __novedades__: agruparNovedadesSupabase(snapshot.attendance_novelties),
        __llamados__: (snapshot.personnel_warnings || []).map(w => ({
            fecha: w.date, puesto: w.post || '', proyecto: w.project || '', provincia: w.province || '',
            nombre_guardia: w.personnel_name || '', motivo: w.reason || '', tipo_llamado: w.type || '', registrado_por: ''
        })),
        __historico__: (snapshot.project_history || []).map(h => ({
            provincia: h.province || '', proyecto: h.project || '', fechaArchivado: h.archived_at || '',
            finReal: h.actual_end_date || '', tipoContrato: '', supervisores: [], snapshot: h.snapshot || { guardias: 0, armas: 0, radios: 0, puestos: [] }
        })),
        __vacantes_nacional__: 0,
        __cedulas__: {},
        __personal_actas__: [],
        __supervisores__: [],
        __personal_contacto__: {}
    };

    const personasPorId = new Map((directorio?.people || []).map(p => [String(p.id), p]));
    const personasPorNombre = new Map((directorio?.people || []).map(p => [String(p.full_name || '').toUpperCase().trim(), p]));
    const asignacionesPorPersona = new Map();
    (directorio?.assignments || []).forEach(a => {
        if (a.personnel_id && !asignacionesPorPersona.has(String(a.personnel_id))) asignacionesPorPersona.set(String(a.personnel_id), a);
    });
    (directorio?.people || []).forEach(p => {
        const asignacion = asignacionesPorPersona.get(String(p.id)) || {};
        const contacto = {
            id:p.id || '', nombre:p.full_name || '', cedula:p.national_id || '', telefono:p.mobile_phone || '',
            fechaIngreso:asignacion.employment_start_date || '', fechaSalida:asignacion.employment_end_date || ''
        };
        salida.__personal_contacto__[String(p.full_name || '').toUpperCase().trim()] = contacto;
        salida.__personal_contacto__[String(p.id)] = contacto;
    });

    const asistenciaPorPuesto = new Map();
    (snapshot.attendance_today || []).forEach(a => {
        const key = String(a.post_id || a.post_name || '').toUpperCase().trim();
        if (!key) return;
        if (!asistenciaPorPuesto.has(key)) asistenciaPorPuesto.set(key, { rotacion: [], activos: [] });
        const grupo = asistenciaPorPuesto.get(key);
        if (a.full_name && !grupo.rotacion.includes(a.full_name)) grupo.rotacion.push(a.full_name);
        if (a.counts_as_on_duty && a.full_name) grupo.activos.push(a);
    });

    // Un sacafranco conserva su fila móvil (sin post_id), pero una cobertura
    // sí conoce el puesto efectivo. Se integra por ID para que aparezca en el
    // punto que está cubriendo hoy y no como una ubicación independiente.
    (coberturasMapa?.coverages || []).forEach(c => {
        const key = String(c.post_id || c.post || '').toUpperCase().trim();
        if (!key || !c.full_name) return;
        if (!asistenciaPorPuesto.has(key)) asistenciaPorPuesto.set(key, { rotacion: [], activos: [], coberturas: [] });
        const grupo = asistenciaPorPuesto.get(key);
        if (!Array.isArray(grupo.coberturas)) grupo.coberturas = [];
        if (!grupo.rotacion.includes(c.full_name)) grupo.rotacion.push(c.full_name);
        const dato = { ...c, coverage: true, mobile_guard: c.is_mobile_guard === true };
        grupo.coberturas.push(dato);
        if (c.counts_as_on_duty !== false && !grupo.activos.some(a => String(a.personnel_id) === String(c.personnel_id))) grupo.activos.push(dato);
    });

    // Toma de lista del turno en curso: si un puesto ya tiene lista tomada,
    // manda sobre la estimación por código diario (es el dato real del turno).
    const listaPorPuesto = new Map();
    (tomaListaMapa?.checks || []).forEach(c => {
        const key = String(c.post_id || '').toUpperCase();
        if (!key) return;
        if (!listaPorPuesto.has(key)) listaPorPuesto.set(key, []);
        listaPorPuesto.get(key).push(c);
    });

    // Sacafrancos en turno: no tienen puesto fijo. Se ubican en los puestos de su
    // proyecto que no tienen guardia en el turno actual (titular libre).
    const horaActualEcuador = Number(new Intl.DateTimeFormat('en-GB', { timeZone:'America/Guayaquil', hour:'2-digit', hour12:false }).format(new Date()));
    const enHorarioAhora = a => {
        const codigo = String(a.code || a.shift_code || '').toUpperCase().trim();
        if (codigo === '4') return horaActualEcuador >= 7 && horaActualEcuador < 19;
        if (codigo === '5') return horaActualEcuador >= 19 || horaActualEcuador < 7;
        if (codigo === '6') return horaActualEcuador >= 14 && horaActualEcuador < 21;
        return true;
    };
    const ubicadosPorCobertura = new Set((coberturasMapa?.coverages || []).map(c => String(c.personnel_id || '')));
    const movilesPorProyecto = new Map();
    (snapshot.attendance_today || []).forEach(a => {
        if (a.post_id || String(a.post_name || '').toUpperCase().trim() !== 'SACAFRANCO') return;
        if (!a.counts_as_on_duty || !a.full_name || !enHorarioAhora(a)) return;
        if (ubicadosPorCobertura.has(String(a.personnel_id || ''))) return;
        const clave = String(a.project_id || '');
        if (!movilesPorProyecto.has(clave)) movilesPorProyecto.set(clave, []);
        movilesPorProyecto.get(clave).push(a);
    });

    const proyectosPorProvincia = new Map();
    (snapshot.projects || []).forEach(p => {
        const provincia = String(p.province || '').toUpperCase().trim();
        if (!proyectosPorProvincia.has(provincia)) proyectosPorProvincia.set(provincia, []);
        const documentos = Array.isArray(p.documents) ? p.documents : [];
        const supervisores = (p.supervisors || []).map(s => s.full_name).filter(Boolean);
        const proyectoLegacy = {
            id: p.id || '', nombre: p.name || '', guardias: Number(p.guards) || 0, armas: Number(p.weapons) || 0,
            radios: Number(p.radios) || 0, puestos: (p.posts || []).length, vacantes: Number(p.vacancies) || 0,
            inicio: (directorio?.projects || []).find(x=>x.id===p.id)?.start_date || p.start_date || '',
            fin: p.planned_end_date || '', tipoContrato: String(p.contract_type || '').toUpperCase(),
            urlDocumento: documentos.find(d => d.type === 'CONTRATO')?.url || '',
            urlKardex: documentos.find(d => d.type === 'KARDEX')?.url || '', supervisores
        };
        proyectosPorProvincia.get(provincia).push(proyectoLegacy);
        salida.__vacantes_nacional__ += proyectoLegacy.vacantes;
        salida.__supervisores__.push(...(p.supervisors || []).map(s => {
            const persona=personasPorId.get(String(s.personnel_id||''))||personasPorNombre.get(String(s.full_name||'').toUpperCase().trim())||{};
            return { personalId:persona.id||s.personnel_id||'',cedula:persona.national_id||s.national_id||'',nombre:s.full_name||persona.full_name||'',provincia,proyecto:p.name||'',estado:'ACTIVO' };
        }));

        (p.posts || []).forEach(po => {
            const keyId = String(po.id || '').toUpperCase();
            const keyNombre = String(po.name || '').toUpperCase().trim();
            const asistencia = asistenciaPorPuesto.get(keyId) || asistenciaPorPuesto.get(keyNombre) || { rotacion: [], activos: [], coberturas: [] };
            // Si existen turnos diurno y nocturno en la misma fecha, el mapa
            // prioriza el que corresponde a la hora actual de Ecuador.
            const horaEcuador = Number(new Intl.DateTimeFormat('en-GB', {
                timeZone:'America/Guayaquil', hour:'2-digit', hour12:false
            }).format(new Date()));
            const correspondeAhora = a => {
                const codigo = String(a.code || a.shift_code || '').toUpperCase().trim();
                const etiqueta = String(a.code_label || '').toUpperCase();
                if (codigo === '4' || etiqueta.includes('DIURNO')) return horaEcuador >= 7 && horaEcuador < 19;
                if (codigo === '5' || etiqueta.includes('NOCTURNO')) return horaEcuador >= 19 || horaEcuador < 7;
                if (codigo === '6' || etiqueta.includes('TURNO TARDE')) return horaEcuador >= 14 && horaEcuador < 21;
                return true;
            };
            const activosEnHorario = asistencia.activos.filter(correspondeAhora);
            let activosMapa = activosEnHorario.length ? activosEnHorario : asistencia.activos;
            const lista = listaPorPuesto.get(keyId) || null;
            const presentesLista = (lista || []).filter(c => c.status === 'PRESENTE');
            if (lista) {
                activosMapa = presentesLista.map(c => ({
                    full_name: c.full_name, personnel_id: c.personnel_id,
                    code_label: `${c.label} ${c.start}-${c.end}${c.double ? ' · DN' : ''}`,
                    shift_code: c.shift, coverage: c.is_cover === true, reason: c.is_cover ? 'CUBRE AUSENCIA' : ''
                }));
            }
            if (!lista && !activosEnHorario.length) {
                const movil = (movilesPorProyecto.get(String(p.id || '')) || []).shift();
                if (movil) activosMapa = [{ ...movil, coverage: true, mobile_guard: true, reason: 'SACAFRANCO CUBRE PUESTO LIBRE' }];
            }
            const activo = activosMapa[0] || null;
            const resumenAsistencia = {
                enTurno: activo?.full_name || null,
                turnoTipo: activo?.code_label || null,
                rotacion: asistencia.rotacion,
                activos: activosMapa.map(a => ({
                    nombre:a.full_name || '', personalId:a.personnel_id || '',
                    turno:a.code_label || a.shift_code || '', codigo:a.code || a.shift_code || '', cobertura:a.coverage === true,
                    sacafranco:a.mobile_guard === true, motivo:a.reason || ''
                })),
                coberturas: asistencia.coberturas || [],
                listaTomada: Boolean(lista),
                sinGuardia: Boolean(lista) && presentesLista.length === 0
            };
            salida.__asistencia__[keyId] = resumenAsistencia;
            salida.__asistencia__[`${String(p.id || '').toUpperCase()}|${keyNombre}`] = resumenAsistencia;
            if (!salida.__asistencia__[keyNombre]) salida.__asistencia__[keyNombre] = resumenAsistencia;
            salida.__puestos__.push({
                puesto_id: po.id || null, proyecto_id: p.id || null,
                provincia, proyecto: p.name || '', nombre_puesto: po.name || '',
                lat: Number(po.latitude) || 0, lng: Number(po.longitude) || 0,
                tipo: po.service_type || '', guardia: asistencia.rotacion.join(', '),
                armado: po.armed ? 'SI' : 'NO', arma: '', tieneLetal: false, tieneNoLetal: false,
                radio: po.has_radio ? 'SI' : 'NO', radio_info: '', turno: po.shift_label || '',
                dias: po.service_days || '', observacion: po.observation || ''
            });
        });
    });

    (snapshot.provinces || []).forEach(p => {
        const nombre = String(p.name || '').toUpperCase().trim();
        const proyectosList = proyectosPorProvincia.get(nombre) || [];
        const supervisores = [...new Set(proyectosList.flatMap(pr => pr.supervisores || []))];
        salida[nombre] = {
            x: Number(p.map_x) || 0, y: Number(p.map_y) || 0,
            tipo: p.office_type || '', estado: p.operational_status || '', cat: p.map_category || 'none',
            guardias: Number(p.guards) || 0, armas: Number(p.weapons) || 0,
            puestos: Number(p.posts) || 0, proyectos: Number(p.projects) || 0,
            vacantes: Number(p.vacancies) || 0, rastrilloSede: Number(p.rastrillo_weapons) || 0,
            urlPermisoOperaciones: p.procedures?.operations_permit_url || '',
            urlTenenciaArmas: p.procedures?.weapons_possession_url || '',
            urlPermisoUniforme: p.procedures?.uniform_permit_url || '',
            tramiteInfo: {
                tramite: p.procedures?.procedure_number || '',
                vigenciaInicio: p.procedures?.valid_from || '',
                vigenciaFin: p.procedures?.valid_until || '',
                estadoTramite: p.procedures?.status || '',
                urlCertificado: p.procedures?.certificate_url || ''
            },
            proyectosList, supervisores
        };
    });
    return salida;
}

async function supabaseCargarDashboardLegacy() {
    const rol = (sessionStorage.getItem('defen_auth_rol') || '').toLowerCase();
    // Permisos vigentes: si el Administrador los cambió, se aplican sin volver a iniciar sesión.
    try {
        const permisos = await supabaseRpc('get_my_permissions', {});
        if (typeof guardarPermisosSesion === 'function') guardarPermisosSesion(permisos);
    } catch (error) { console.warn('Permisos:', error.message || error); }
    const verAsistencia = typeof usuarioPuedeVerAsistencia === 'function' ? usuarioPuedeVerAsistencia()
        : ['admin','coordinacion_general','operaciones','central_monitoreo'].includes(rol);
    const puedeVerRadios = typeof usuarioPuedeVerRadiosDetalle === 'function'
        ? usuarioPuedeVerRadiosDetalle()
        : ['admin', 'coordinacion_general', 'operaciones', 'sistemas'].includes((sessionStorage.getItem('defen_auth_rol') || '').toLowerCase());
    const puedeVerArmamento = typeof usuarioPuedeVerArmamentoDetalle === 'function'
        ? usuarioPuedeVerArmamentoDetalle()
        : ['admin', 'operaciones'].includes(rol);
    const puedeVerLlamados = typeof tienePermiso === 'function'
        ? tienePermiso('llamados.ver', ['coordinacion_general', 'operaciones', 'gdp'])
        : ['admin', 'coordinacion_general', 'operaciones', 'gdp'].includes(rol);
    const [snapshot, radios, workspaceArmamento, workspaceLlamados, directorio, coberturasMapa, tomaListaMapa] = await Promise.all([
        supabaseRpc('get_dashboard_snapshot_v2'),
        puedeVerRadios ? supabaseCargarRadiosDetalle() : Promise.resolve([]),
        puedeVerArmamento ? cargarWorkspaceArmamentoSupabase() : Promise.resolve(null),
        puedeVerLlamados && typeof SUPABASE_PERSONNEL_WARNINGS_ENABLED !== 'undefined' && SUPABASE_PERSONNEL_WARNINGS_ENABLED
            ? supabaseCargarWorkspaceLlamadosAtencion().catch(error => { console.warn('Llamados de atención:', error.message); return null; })
            : Promise.resolve(null),
        supabaseCargarDirectorioPersonal().catch(error => { console.warn('Directorio de personal:', error.message); return null; }),
        verAsistencia
            ? supabaseRpc('get_dashboard_post_coverage_today').catch(error => { console.warn('Coberturas del mapa:', error.message); return null; })
            : Promise.resolve(null),
        verAsistencia
            ? supabaseRpc('get_roll_call_live').catch(error => { console.warn('Toma de lista del mapa:', error.message); return null; })
            : Promise.resolve(null)
    ]);
    const salida = adaptarSnapshotSupabase(snapshot, directorio, coberturasMapa, tomaListaMapa);
    if (puedeVerRadios) salida.__radios_detalle__ = radios;
    if (workspaceLlamados) salida.__llamados__ = adaptarLlamadosAtencionSupabase(workspaceLlamados.warnings);
    if (workspaceArmamento) {
        const armasPorPuesto = new Map();
        (workspaceArmamento.weapons || [])
            .filter(w => w.post_id && String(w.state || '').toUpperCase() === 'ACTIVO')
            .forEach(w => {
                const clave = String(w.post_id);
                if (!armasPorPuesto.has(clave)) armasPorPuesto.set(clave, []);
                armasPorPuesto.get(clave).push(w);
            });
        (salida.__puestos__ || []).forEach(puesto => {
            const armas = armasPorPuesto.get(String(puesto.puesto_id || '')) || [];
            if (!armas.length) return;
            puesto.arma = armas.map(w => w.serial_number).filter(Boolean).join(' · ');
            puesto.tieneLetal = armas.some(w => {
                const clase = String(w.weapon_class || '').toUpperCase().replace(/\s/g, '');
                return clase.includes('LETAL') && !clase.includes('NOLETAL');
            });
            puesto.tieneNoLetal = armas.some(w => String(w.weapon_class || '').toUpperCase().replace(/\s/g, '').includes('NOLETAL'));
        });
        salida.__armamento_detalle__ = armamentoDetalle.map(arma => ({ ...arma }));
    }
    return salida;
}

async function supabasePrevisualizarArchivoProyecto(projectId) {
    return supabaseRpc('preview_project_archive', { p_project_id: projectId });
}

async function supabaseArchivarProyecto(payload) {
    return supabaseRpc('archive_project_application', { p_payload: payload });
}

function adaptarLlamadosAtencionSupabase(filas) {
    return (Array.isArray(filas) ? filas : []).map(w => ({
        id: w.id || '',
        fecha: w.warning_date || '',
        puesto: w.post_name || '',
        proyecto: w.project_name || '',
        provincia: w.province_name || '',
        nombre_guardia: w.personnel_name || '',
        motivo: w.reason || '',
        tipo_llamado: w.warning_type || '',
        registrado_por: w.registered_by_name || ''
    }));
}

async function supabaseCargarWorkspaceLlamadosAtencion(limite = 300) {
    return supabaseRpc('get_personnel_warning_workspace', { p_limit: limite });
}

async function supabaseCrearLlamadoAtencion(payload) {
    return supabaseRpc('create_personnel_warning_application', { p_payload: payload });
}

async function supabaseCargarWorkspaceProyectos() {
    return supabaseRpc('get_project_onboarding_workspace');
}

async function supabaseCargarWorkspacePersonalDotacion() {
    return supabaseRpc('get_personal_duty_workspace');
}

async function supabaseCargarFechasPersonalDotacion() {
    return supabaseRpc('get_personal_duty_dates');
}

async function supabaseGuardarPersonalDotacion(payload) {
    return supabaseRpc('save_personal_duty_assignment', { p_payload: payload });
}

async function supabaseCargarDirectorioPersonal() {
    return supabaseRpc('get_personnel_directory_application');
}

async function supabaseGuardarSupervisor(payload) {
    return supabaseRpc('save_supervisor_profile_application', { p_payload: payload });
}

async function supabaseActualizarContactoPersonal(payload) {
    return supabaseRpc('update_personnel_contact_application', { p_payload: payload });
}

async function supabaseGuardarProyecto(payload) {
    return supabaseRpc('save_project_onboarding', { p_payload: payload });
}

async function supabaseGuardarPuestoProyecto(payload) {
    return supabaseRpc('save_project_post_onboarding', { p_payload: payload });
}

async function supabaseConfirmarAltaProyecto(projectId, confirmation) {
    return supabaseRpc('confirm_project_onboarding', { p_project_id: projectId, p_confirmation: confirmation });
}

async function supabaseImportarNominaProyecto(payload, dryRun = true) {
    return supabaseRpc('import_project_personnel_roster', { p_payload: payload, p_dry_run: dryRun });
}

async function supabaseReiniciarNominaPeriodo(confirmation) {
    return supabaseRpc('reset_open_attendance_roster', { p_confirmation: confirmation });
}

async function supabaseCambiarSupervisorProyecto(payload) {
    return supabaseRpc('set_project_supervisor_application', { p_payload: payload });
}

async function supabaseEliminarSupervisor(payload) {
    return supabaseRpc('deactivate_supervisor_profile_application', { p_payload: payload });
}

async function supabaseRegistrarDocumentoProyecto(payload) {
    return supabaseRpc('register_project_document_application', { p_payload: payload });
}

async function supabaseCargarWorkspaceUsuarios() {
    return supabaseRpc('get_user_access_workspace');
}

async function supabaseGuardarAccesoUsuario(payload) {
    return supabaseRpc('save_user_access_application', { p_payload: payload });
}

// Permisos configurables (solo Administrador)
function supabaseCargarPermisosAdmin() { return supabaseRpc('get_permission_admin_workspace', {}); }
function supabaseGuardarPermisosRol(roleCode, codigos) { return supabaseRpc('save_role_permissions', { p_role_code: roleCode, p_permissions: codigos }); }
function supabaseGuardarPermisosUsuario(profileId, cambios) { return supabaseRpc('save_user_permission_overrides', { p_profile_id: profileId, p_overrides: cambios }); }

// Cambio de contraseña de otro usuario (Edge Function con clave de servicio en el servidor)
async function supabaseCambiarClaveUsuarioAdmin(userId, password) {
    DefenSecurity.rateLimit('edge:admin-reset-password', 10, 600);
    let token = await supabaseTokenVigente();
    const invocar = () => supabasePeticion('/functions/v1/admin-reset-password', {
        method: 'POST', headers: supabaseHeaders(token, true), body: JSON.stringify({ user_id: userId, password })
    });
    try { return await invocar(); }
    catch (error) {
        if (error instanceof TypeError || /failed to fetch|networkerror/i.test(String(error?.message || ''))) {
            throw new Error('NO SE PUDO CONTACTAR LA FUNCIÓN DE CONTRASEÑAS. VERIFICA QUE ESTÉ DESPLEGADA.');
        }
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return invocar();
    }
}

async function supabaseCrearUsuarioAdmin(payload) {
    DefenSecurity.rateLimit('edge:admin-create-user',5,600);
    DefenSecurity.validatePayload(payload,'admin-create-user');
    let token = await supabaseTokenVigente();
    const invocar = () => supabasePeticion('/functions/v1/admin-create-user', {
        method:'POST', headers:supabaseHeaders(token, true), body:JSON.stringify(payload)
    });
    try { return await invocar(); }
    catch (error) {
        if(error instanceof TypeError||/failed to fetch|networkerror/i.test(String(error?.message||'')))throw new Error('NO SE PUDO CONTACTAR LA FUNCIÓN DE USUARIOS. VERIFICA ALLOWED_ORIGINS Y VUELVE A DESPLEGAR admin-create-user.');
        if (error.status!==401) throw error;
        token=await supabaseRenovarSesion();
        try{return await invocar();}catch(reintento){
            if(reintento instanceof TypeError||/failed to fetch|networkerror/i.test(String(reintento?.message||'')))throw new Error('NO SE PUDO CONTACTAR LA FUNCIÓN DE USUARIOS. VERIFICA ALLOWED_ORIGINS Y VUELVE A DESPLEGAR admin-create-user.');
            throw reintento;
        }
    }
}

async function supabaseEliminarActaArmamento(codigo, motivo) {
    return supabaseRpc('delete_weapon_act_application', { p_act_code: codigo, p_reason: motivo });
}

async function supabaseCargarAuditoriaSistema(desde, hasta, modulo = 'TODOS', busqueda = '', limite = 1000) {
    return supabaseRpc('get_system_audit_workspace', {
        p_from: desde || null,
        p_to: hasta || null,
        p_module: modulo || 'TODOS',
        p_search: busqueda || null,
        p_limit: limite
    });
}

async function supabaseCargarSaludSistema() {
    return supabaseRpc('get_system_health_workspace');
}

async function supabaseSubirDocumentoProyecto(archivo, projectId, tipo) {
    const mime = String(archivo?.type || '').toLowerCase();
    const extensiones = {
        'application/pdf':'pdf',
        'application/vnd.ms-excel':'xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx'
    };
    const extension = extensiones[mime] || String(archivo?.name || '').split('.').pop().toLowerCase();
    if (!['pdf','xls','xlsx'].includes(extension)) throw new Error('El documento debe ser PDF, XLS o XLSX.');
    if (!archivo?.size || archivo.size > 10 * 1024 * 1024) throw new Error('El documento no puede superar 10 MB.');
    const tiposPorExtension = {
        pdf:'application/pdf',
        xls:'application/vnd.ms-excel',
        xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    };
    const contentType = extensiones[mime] ? mime : tiposPorExtension[extension];
    const categoria = String(tipo || 'OTRO').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const ruta = `${projectId}/${categoria}/${crypto.randomUUID()}.${extension}`;
    let token = await supabaseTokenVigente();
    const subir = async () => {
        const respuesta = await fetch(`${SUPABASE_URL}/storage/v1/object/project-documents/${supabaseRutaStorage(ruta)}`, {
            method:'POST', headers:{...supabaseHeaders(token),'Content-Type':contentType,'x-upsert':'false'}, body:archivo
        });
        if (respuesta.ok) return ruta;
        const texto = await respuesta.text(); let cuerpo=null; try{cuerpo=texto?JSON.parse(texto):null}catch(_){cuerpo=texto}
        const error = new Error(cuerpo?.message || cuerpo?.error || `No se pudo cargar el documento (HTTP ${respuesta.status}).`); error.status=respuesta.status; throw error;
    };
    try { return await subir(); }
    catch (error) { if (error.status!==401) throw error; token=await supabaseRenovarSesion(); return subir(); }
}

async function supabaseEliminarDocumentoProyecto(ruta) {
    if (!ruta) return;
    let token = await supabaseTokenVigente();
    const eliminar = () => supabasePeticion(`/storage/v1/object/project-documents/${supabaseRutaStorage(ruta)}`, {method:'DELETE',headers:supabaseHeaders(token)});
    try{return await eliminar();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return eliminar();}
}

async function supabaseUrlFirmadaDocumentoProyecto(ruta, segundos = 300) {
    const respuesta = await supabaseRpcStorageFirmadaEnBucket('project-documents', ruta, segundos);
    const firmada = respuesta?.signedURL || respuesta?.signedUrl || '';
    if (!firmada) throw new Error('No se pudo generar el enlace temporal del documento.');
    return firmada.startsWith('http') ? firmada : `${SUPABASE_URL}/storage/v1${firmada}`;
}

let supabaseWeaponWorkspacePromise = null;
let supabaseWeaponWorkspace = null;

function adaptarWeaponWorkspace(workspace) {
    if (!workspace || workspace.schema_version !== 1 || !Array.isArray(workspace.weapons)) {
        throw new Error('Supabase devolvió un contrato de armamento incompatible.');
    }
    armamentoDetalle = workspace.weapons.map(w => ({
        idArma: w.id,
        codigoArma: w.weapon_code || '',
        numeroDocumento: w.document_number || '',
        propietario: w.owner_name || '',
        clase: w.weapon_class || '',
        tipo: w.weapon_type || '',
        marca: w.brand || '',
        modelo: w.model || '',
        calibre: w.caliber || '',
        serie: w.serial_number || '',
        categoria: w.category || '',
        fechaEmision: w.issue_date || '',
        fechaExpiracion: w.expiration_date || '',
        urlCredencial: w.credential_url || '',
        urlImagenArma: w.photo_url || '',
        rutaCredencial: w.credential_storage_path || '',
        rutaImagenArma: w.photo_storage_path || '',
        estado: w.state || '',
        provinciaId: w.province_id || null,
        provincia: w.province || '',
        ciudad: w.city || '',
        proyectoId: w.project_id || null,
        proyecto: w.project || '',
        puestoId: w.post_id || null,
        puesto: w.post || '',
        ubicacion: w.location || '',
        responsablePersonalId: w.responsible_personnel_id || null,
        responsableNombre: w.responsible_name || '',
        responsableCedula: w.responsible_national_id || '',
        destinoProvinciaId: w.destination_province_id || null,
        destinoCiudad: w.destination_city || '',
        destinoProyectoId: w.destination_project_id || null,
        destinoPuestoId: w.destination_post_id || null,
        destinoUbicacion: w.destination_location || '',
        urlGuiaEnvio: w.outbound_guide_url || '',
        urlGuiaRetorno: w.return_guide_url || '',
        estadoDocumental: w.document_status || '',
        condicionTecnica: w.technical_condition || '',
        bloqueadaAsignacion: Boolean(w.assignment_blocked),
        motivoBloqueo: w.block_reason || '',
        idActaActual: w.current_act_id || '',
        actaVigente: w.current_act_code || '',
        idMovimientoActual: w.current_movement_id || '',
        idMantenimientoActual: w.current_maintenance_id || '',
        fechaUltimoMovimiento: w.last_movement_at || '',
        fechaUltimaNovedadTecnica: w.last_technical_event_at || ''
    }));
    supervisoresActas = (workspace.supervisors || []).map(s => ({
        idAsignacion: s.assignment_id,
        personalId: s.personnel_id,
        cedula: s.national_id || '',
        nombre: s.full_name || '',
        provinciaId: s.province_id,
        provincia: s.province || '',
        proyectoId: s.project_id,
        proyecto: s.project || '',
        estado: 'ACTIVO'
    }));
    supabaseWeaponWorkspace = workspace;
    return workspace;
}

async function cargarWorkspaceArmamentoSupabase(forzar = false) {
    if (!backendUsaSupabase()) return null;
    if (supabaseWeaponWorkspace && !forzar) return supabaseWeaponWorkspace;
    if (supabaseWeaponWorkspacePromise && !forzar) return supabaseWeaponWorkspacePromise;
    supabaseWeaponWorkspacePromise = (async () => {
        const workspace = await supabaseRpc('get_weapon_workspace');
        return adaptarWeaponWorkspace(workspace);
    })();
    try { return await supabaseWeaponWorkspacePromise; }
    finally { supabaseWeaponWorkspacePromise = null; }
}

function invalidarWorkspaceArmamentoSupabase() {
    supabaseWeaponWorkspace = null;
    supabaseWeaponWorkspacePromise = null;
}

async function supabaseCrearActaArmamento(payload) {
    return supabaseRpc('create_weapon_act', { p_payload: payload });
}

async function supabaseListarActasArmamento(limite = 200) {
    return supabaseRpc('list_weapon_acts', { p_limit: limite });
}

async function supabaseObtenerActaArmamento(codigo) {
    return supabaseRpc('get_weapon_act_detail', { p_act_code: codigo });
}

let supabaseWeaponDispatchWorkspace = null;
let supabaseWeaponDispatchPromise = null;

function adaptarWorkspaceDespachoArmamento(workspace) {
    if (!workspace || workspace.schema_version !== 1
        || !Array.isArray(workspace.people) || !Array.isArray(workspace.in_transit)) {
        throw new Error('Supabase devolvió un contrato de despacho incompatible.');
    }
    personalActas = workspace.people.map(persona => ({
        idAsignacion: persona.assignment_id || '',
        personalId: persona.personnel_id || '',
        cedula: persona.national_id || '',
        nombre: persona.full_name || '',
        cargo: persona.is_support ? 'PERSONAL DE APOYO' : '',
        provinciaId: persona.province_id || null,
        provincia: persona.province || '',
        proyectoId: persona.project_id || null,
        proyecto: persona.project || '',
        puestoId: persona.post_id || null,
        puesto: persona.post || '',
        estado: persona.assignment_status || ''
    }));
    workspace.in_transit = workspace.in_transit.filter(lote =>
        !String(lote.movement_type || '').startsWith('MANTENIMIENTO_')
    );
    supabaseWeaponDispatchWorkspace = workspace;
    return workspace;
}

async function cargarWorkspaceDespachoArmamentoSupabase(forzar = false) {
    if (!backendUsaSupabase()) return null;
    if (supabaseWeaponDispatchWorkspace && !forzar) return supabaseWeaponDispatchWorkspace;
    if (supabaseWeaponDispatchPromise && !forzar) return supabaseWeaponDispatchPromise;
    supabaseWeaponDispatchPromise = (async () => {
        const workspace = await supabaseRpc('get_weapon_dispatch_workspace');
        return adaptarWorkspaceDespachoArmamento(workspace);
    })();
    try { return await supabaseWeaponDispatchPromise; }
    finally { supabaseWeaponDispatchPromise = null; }
}

function invalidarWorkspaceDespachoArmamentoSupabase() {
    supabaseWeaponDispatchWorkspace = null;
    supabaseWeaponDispatchPromise = null;
}

function supabaseRutaStorage(ruta) {
    return String(ruta || '').split('/').map(encodeURIComponent).join('/');
}

async function supabaseSubirGuiaArmamento(archivo, solicitudId, carpeta = 'dispatch') {
    if (!(archivo instanceof Blob)) throw new Error('Selecciona la guía PDF.');
    if (archivo.type && archivo.type !== 'application/pdf') throw new Error('La guía debe estar en formato PDF.');
    if (archivo.size > 10 * 1024 * 1024) throw new Error('La guía PDF no puede superar 10 MB.');
    const id = String(solicitudId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('La solicitud de la guía no tiene un identificador válido.');
    const ahora = new Date();
    const ruta = `${carpeta}/${ahora.getUTCFullYear()}/${String(ahora.getUTCMonth() + 1).padStart(2, '0')}/${id}.pdf`;
    let token = await supabaseTokenVigente();
    const subir = async () => {
        const respuesta = await fetch(`${SUPABASE_URL}/storage/v1/object/weapon-guides/${supabaseRutaStorage(ruta)}`, {
            method: 'POST',
            headers: { ...supabaseHeaders(token), 'Content-Type': 'application/pdf', 'x-upsert': 'false' },
            body: archivo
        });
        if (respuesta.ok) return { path: ruta, reused: false };
        const texto = await respuesta.text();
        let cuerpo = null;
        try { cuerpo = texto ? JSON.parse(texto) : null; } catch (_) { cuerpo = texto; }
        if (respuesta.status === 409) return { path: ruta, reused: true };
        const error = new Error(cuerpo?.message || cuerpo?.error || `No se pudo cargar la guía (HTTP ${respuesta.status}).`);
        error.status = respuesta.status;
        throw error;
    };
    try { return await subir(); }
    catch (error) {
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return subir();
    }
}

async function supabaseEliminarGuiaArmamento(ruta) {
    if (!ruta) return;
    let token = await supabaseTokenVigente();
    const eliminar = () => supabasePeticion(
        `/storage/v1/object/weapon-guides/${supabaseRutaStorage(ruta)}`,
        { method: 'DELETE', headers: supabaseHeaders(token) }
    );
    try { return await eliminar(); }
    catch (error) {
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return eliminar();
    }
}

function supabaseHuellaNovedadArmamento(partes) {
    return partes.map(valor => String(valor ?? '').trim().toUpperCase().replace(/\s+/g, ' ')).join('|');
}

async function supabaseDeclararNovedadArmamento(arma, tipo, fecha, observacion, solicitudId) {
    if (!arma?.idArma) throw new Error('El arma seleccionada no tiene identificador en Supabase.');
    const tipoRpc = String(tipo || '').toUpperCase() === 'CONFISCADA' ? 'CONFISCADA' : 'PERDIDA';
    const huella = supabaseHuellaNovedadArmamento([
        'INCIDENT', arma.idArma, tipoRpc, fecha, observacion
    ]);
    return supabaseRpc('declare_weapon_incident', { p_payload: {
        weapon_id: arma.idArma,
        incident_type: tipoRpc,
        effective_at: `${fecha}T12:00:00-05:00`,
        observation: observacion,
        request_id: solicitudId,
        request_fingerprint: huella
    }});
}

async function supabaseIniciarRecuperacionArmamento(arma, destino, fecha, observacion, solicitudId, rutaGuia) {
    if (!arma?.idArma) throw new Error('El arma seleccionada no tiene identificador en Supabase.');
    const huella = supabaseHuellaNovedadArmamento([
        'RECOVERY', arma.idArma, destino, fecha, observacion
    ]);
    return supabaseRpc('start_weapon_recovery', { p_payload: {
        weapon_id: arma.idArma,
        destination_province: destino,
        effective_at: `${fecha}T12:00:00-05:00`,
        observation: observacion,
        guide_storage_path: rutaGuia,
        request_id: solicitudId,
        request_fingerprint: huella
    }});
}

let supabaseWeaponMaintenanceWorkspace = null;
let supabaseWeaponMaintenancePromise = null;

function adaptarWorkspaceMantenimientoArmamento(workspace) {
    if (!workspace || workspace.schema_version !== 1 || !Array.isArray(workspace.maintenances)) {
        throw new Error('Supabase devolvió un contrato de mantenimiento incompatible.');
    }
    const mantenimientos = workspace.maintenances.map(m => ({
        idMantenimiento: m.id,
        codigo: m.maintenance_code || '',
        idArma: m.weapon_id,
        codigoArma: m.weapon_code || '',
        serie: m.serial_number || '',
        tipoServicio: m.service_type || '',
        modalidad: m.modality || '',
        estadoMantenimiento: m.status || '',
        condicionReportada: m.reported_condition || '',
        problema: m.initial_observation || '',
        armeroTipo: m.provider_type || '',
        armeroNombre: m.provider_name || '',
        armeroUbicacion: m.provider_location || '',
        fechaReporte: m.reported_at || '',
        fechaSalida: m.started_at || '',
        fechaRecepcionArmero: m.provider_received_at || '',
        diagnostico: m.diagnosis || '',
        fechaFinalizacion: m.diagnosed_at || m.completed_at || '',
        resultado: m.result || '',
        destinoRastrillo: m.return_location || '',
        fechaRetornoInicio: m.return_started_at || '',
        fechaRetornoRastrillo: m.return_received_at || '',
        rutaGuiaEnvio: m.outbound_guide_storage_path || '',
        rutaGuiaRetorno: m.return_guide_storage_path || '',
        codigoActa: m.act_code || '',
        diasAbierto: m.days_open
    }));
    supabaseWeaponMaintenanceWorkspace = workspace;
    return { ...workspace, mantenimientos };
}

async function cargarWorkspaceMantenimientoArmamentoSupabase(forzar = false) {
    if (!backendUsaSupabase()) return null;
    if (supabaseWeaponMaintenanceWorkspace && !forzar) {
        return adaptarWorkspaceMantenimientoArmamento(supabaseWeaponMaintenanceWorkspace);
    }
    if (supabaseWeaponMaintenancePromise && !forzar) return supabaseWeaponMaintenancePromise;
    supabaseWeaponMaintenancePromise = (async () => {
        const workspace = await supabaseRpc('get_weapon_maintenance_workspace');
        return adaptarWorkspaceMantenimientoArmamento(workspace);
    })();
    try { return await supabaseWeaponMaintenancePromise; }
    finally { supabaseWeaponMaintenancePromise = null; }
}

function invalidarWorkspaceMantenimientoArmamentoSupabase() {
    supabaseWeaponMaintenanceWorkspace = null;
    supabaseWeaponMaintenancePromise = null;
}

async function supabaseListarHistorialMovimientos(filtros = {}) {
    const respuesta = await supabaseRpc('get_weapon_movement_history', { p_filters: {
        query: filtros.consulta || null,
        movement_type: filtros.tipo || null,
        state: filtros.estado || null,
        province: filtros.provincia || null,
        project: filtros.proyecto || null,
        from: filtros.desde || null,
        to: filtros.hasta || null,
        page: filtros.pagina || 1,
        limit: filtros.limite || 100,
        export: filtros.exportar === true
    }});
    if (!respuesta || respuesta.schema_version !== 1 || !Array.isArray(respuesta.movimientos)) {
        throw new Error('Supabase devolvió un historial de movimientos incompatible.');
    }
    return { ok: true, ...respuesta };
}

async function supabaseCargarIndicadoresHistorialArmamento() {
    const respuesta = await supabaseRpc('get_weapon_history_insights');
    if (!respuesta || respuesta.schema_version !== 1 || !Array.isArray(respuesta.weapons)) {
        throw new Error('Supabase devolvió indicadores históricos incompatibles.');
    }
    return respuesta;
}

async function supabaseCargarContextoRegularizaciones(codigos = []) {
    return supabaseRpc('get_weapon_regularization_context', { p_act_codes: codigos });
}

function supabaseArmaPorSerieMantenimiento(serie) {
    const arma = (armamentoDetalle || []).find(item => String(item.serie || '') === String(serie || ''));
    if (!arma?.idArma) throw new Error('No se encontró el arma seleccionada en Supabase.');
    return arma;
}

function supabaseIdSolicitudMantenimiento(valor) {
    const existente = String(valor || '').trim();
    if (/^[0-9a-f-]{36}$/i.test(existente)) return existente;
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    throw new Error('El navegador no puede generar un identificador seguro para la solicitud.');
}

async function supabaseEjecutarAccionMantenimiento(payload) {
    const accion = payload?.accion || '';
    const solicitudId = supabaseIdSolicitudMantenimiento(payload?.idSolicitud);
    const fecha = payload?.fecha;
    const effectiveAt = `${fecha}T12:00:00-05:00`;
    let rutaGuia = '', cargaReutilizada = false, rpcIniciado = false;
    try {
        if (accion === 'reportar_estado_tecnico') {
            const arma = supabaseArmaPorSerieMantenimiento(payload.serie);
            const seleccion = String(payload.condicion || '').toUpperCase();
            const condicion = seleccion === 'NO OPERATIVA' ? 'NO_APTA' : 'MAL_ESTADO';
            const bloqueada = seleccion !== 'CON NOVEDAD';
            const huella = supabaseHuellaNovedadArmamento(['TECHNICAL', arma.idArma, seleccion, fecha, payload.observacion]);
            const r = await supabaseRpc('report_weapon_condition_application', { p_payload: {
                weapon_id: arma.idArma, condition: condicion, assignment_blocked: bloqueada,
                effective_at: effectiveAt, observation: payload.observacion,
                request_id: solicitudId, request_fingerprint: huella
            }});
            return { ...r, ok: true, mensaje: bloqueada ? 'Novedad registrada. El arma quedó bloqueada para asignaciones.' : 'Novedad registrada sin bloquear el arma.' };
        }
        if (accion === 'iniciar_mantenimiento_arma') {
            const arma = supabaseArmaPorSerieMantenimiento(payload.serie);
            const modalidad = String(payload.modalidad || '').toUpperCase();
            if (modalidad === 'EXTERNO' && payload.guia) {
                const carga = await supabaseSubirGuiaArmamento(payload.guia, solicitudId, 'maintenance-outbound');
                rutaGuia = carga.path; cargaReutilizada = carga.reused;
            }
            const condicionActual = String(arma.condicionTecnica || '').toUpperCase();
            const condicion = condicionActual === 'NO_APTA' ? 'NO_APTA' : 'MAL_ESTADO';
            const huella = supabaseHuellaNovedadArmamento(['MAINTENANCE', arma.idArma, modalidad,
                payload.tipoServicio, payload.armeroTipo, payload.armeroNombre, payload.armeroUbicacion,
                fecha, payload.problema]);
            rpcIniciado = true;
            const r = await supabaseRpc('start_weapon_maintenance', { p_payload: {
                weapon_id: arma.idArma, modality: modalidad, service_type: payload.tipoServicio,
                provider_type: payload.armeroTipo, provider_name: payload.armeroNombre,
                provider_location: payload.armeroUbicacion, reported_condition: condicion,
                observation: payload.problema, effective_at: effectiveAt,
                guide_storage_path: rutaGuia || null, request_id: solicitudId,
                request_fingerprint: huella
            }});
            if (r?.idempotent && rutaGuia && !cargaReutilizada) await supabaseEliminarGuiaArmamento(rutaGuia);
            rutaGuia = '';
            return { ...r, ok: true, mensaje: modalidad === 'LOCAL' ? 'Mantenimiento local iniciado.' : 'El arma quedó EN TRÁNSITO hacia el armero.' };
        }
        if (accion === 'confirmar_recepcion_armero') {
            const huella = supabaseHuellaNovedadArmamento(['PROVIDER-RECEIPT', payload.idMantenimiento, fecha]);
            const r = await supabaseRpc('confirm_weapon_maintenance_provider_receipt', { p_payload: {
                maintenance_id: payload.idMantenimiento, effective_at: effectiveAt,
                request_id: solicitudId, request_fingerprint: huella
            }});
            return { ...r, ok: true, mensaje: 'Recepción confirmada. El arma quedó EN DIAGNÓSTICO.' };
        }
        if (accion === 'finalizar_mantenimiento_arma') {
            const resultado = payload.resultado === 'NO REPARABLE' ? 'NO_REPARABLE' : 'APTA';
            const huella = supabaseHuellaNovedadArmamento(['MAINTENANCE-RESULT', payload.idMantenimiento,
                resultado, fecha, payload.diagnostico, payload.observacion]);
            const r = await supabaseRpc('complete_weapon_maintenance', { p_payload: {
                maintenance_id: payload.idMantenimiento, result: resultado,
                diagnosis: payload.diagnostico, observation: payload.observacion,
                effective_at: effectiveAt, request_id: solicitudId, request_fingerprint: huella
            }});
            return { ...r, ok: true, mensaje: resultado === 'NO_REPARABLE' ? 'El arma quedó NO APTA y bloqueada.' : r.status === 'FINALIZADO' ? 'Mantenimiento local finalizado; se conservó la asignación.' : 'Reparación registrada. Falta retornar el arma al rastrillo.' };
        }
        if (accion === 'iniciar_retorno_mantenimiento') {
            const carga = await supabaseSubirGuiaArmamento(payload.guia, solicitudId, 'maintenance-return');
            rutaGuia = carga.path; cargaReutilizada = carga.reused;
            const huella = supabaseHuellaNovedadArmamento(['MAINTENANCE-RETURN', payload.idMantenimiento,
                payload.destino, fecha]);
            rpcIniciado = true;
            const r = await supabaseRpc('start_weapon_maintenance_return', { p_payload: {
                maintenance_id: payload.idMantenimiento, destination_province: payload.destino,
                guide_storage_path: rutaGuia, effective_at: effectiveAt,
                observation: 'RETORNO DESDE MANTENIMIENTO', request_id: solicitudId,
                request_fingerprint: huella
            }});
            if (r?.idempotent && !cargaReutilizada) await supabaseEliminarGuiaArmamento(rutaGuia);
            rutaGuia = '';
            return { ...r, ok: true, mensaje: 'Retorno iniciado. El arma quedó EN TRÁNSITO hacia el rastrillo.' };
        }
        if (accion === 'confirmar_retorno_mantenimiento') {
            const huella = supabaseHuellaNovedadArmamento(['MAINTENANCE-RETURN-RECEIPT', payload.idMantenimiento, fecha]);
            const r = await supabaseRpc('confirm_weapon_maintenance_return', { p_payload: {
                maintenance_id: payload.idMantenimiento, effective_at: effectiveAt,
                request_id: solicitudId, request_fingerprint: huella
            }});
            return { ...r, ok: true, mensaje: 'Retorno confirmado. El arma quedó OPERATIVA en RASTRILLO.' };
        }
        throw new Error('La acción de mantenimiento no está soportada en Supabase.');
    } catch (error) {
        const errorConfirmadoSinEscritura = Number(error?.status) >= 400 && Number(error?.status) < 500;
        if (rutaGuia && (!rpcIniciado || errorConfirmadoSinEscritura)) {
            try { await supabaseEliminarGuiaArmamento(rutaGuia); } catch (_) {}
        }
        throw error;
    }
}

async function supabaseUrlFirmadaGuiaArmamento(ruta, segundos = 300) {
    const respuesta = await supabaseRpcStorageFirmada(ruta, segundos);
    const firmada = respuesta?.signedURL || respuesta?.signedUrl || '';
    if (!firmada) throw new Error('No se pudo generar el enlace temporal de la guía.');
    return firmada.startsWith('http') ? firmada : `${SUPABASE_URL}/storage/v1${firmada}`;
}

async function supabaseUrlFirmadaEvidenciaArmamento(ruta, segundos = 300) {
    const respuesta = await supabaseRpcStorageFirmadaEnBucket('weapon-evidence', ruta, segundos);
    const firmada = respuesta?.signedURL || respuesta?.signedUrl || '';
    if (!firmada) throw new Error('No se pudo generar el enlace temporal de la evidencia.');
    return firmada.startsWith('http') ? firmada : `${SUPABASE_URL}/storage/v1${firmada}`;
}

async function supabaseEvidenciaArmamentoBase64(ruta) {
    if (!ruta) return '';
    const url = await supabaseUrlFirmadaEvidenciaArmamento(ruta, 120);
    const respuesta = await fetch(url, { cache: 'no-store' });
    if (!respuesta.ok) throw new Error(`No se pudo descargar la evidencia (HTTP ${respuesta.status}).`);
    const blob = await respuesta.blob();
    return new Promise((resolve, reject) => {
        const lector = new FileReader();
        lector.onload = () => resolve(String(lector.result || ''));
        lector.onerror = () => reject(new Error('No se pudo preparar la evidencia para el PDF.'));
        lector.readAsDataURL(blob);
    });
}

// Descarga privada directa para procesos masivos. A diferencia de una URL
// firmada, utiliza GET y no consume el límite de mutaciones del Storage.
async function supabaseDescargarEvidenciaArmamentoBlob(ruta) {
    if (!ruta) throw new Error('La credencial no tiene una ruta de almacenamiento.');
    let token = await supabaseTokenVigente();
    const descargar = async () => {
        const respuesta = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/weapon-evidence/${supabaseRutaStorage(ruta)}`, {
            method:'GET', headers:supabaseHeaders(token), cache:'no-store'
        });
        if (respuesta.ok) return respuesta.blob();
        let mensaje=`No se pudo descargar la credencial (HTTP ${respuesta.status}).`;
        try { const cuerpo=await respuesta.json();mensaje=cuerpo?.message||cuerpo?.error||mensaje; } catch (_) {}
        const error=new Error(mensaje);error.status=respuesta.status;throw error;
    };
    try { return await descargar(); }
    catch (error) {
        if (error.status!==401) throw error;
        token=await supabaseRenovarSesion();
        return descargar();
    }
}

async function supabaseSubirEvidenciaArmamento(archivo, weaponId, tipo) {
    const id = String(weaponId || '').trim(), kind = tipo === 'credential' ? 'credentials' : tipo === 'photo' ? 'photos' : '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !kind) throw new Error('El arma o el tipo de evidencia no es válido.');
    const mime = String(archivo?.type || '').toLowerCase(), extensiones = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}, extension = extensiones[mime] || '';
    if (!extension) throw new Error('La evidencia debe ser JPG, PNG o WEBP.');
    if (!archivo.size || archivo.size > 5 * 1024 * 1024) throw new Error('La evidencia preparada debe pesar menos de 5 MB.');
    const ruta = `${kind}/${id}/${crypto.randomUUID()}.${extension}`;
    let token = await supabaseTokenVigente();
    const subir = async () => {
        const respuesta = await fetch(`${SUPABASE_URL}/storage/v1/object/weapon-evidence/${supabaseRutaStorage(ruta)}`, {
            method:'POST', headers:{...supabaseHeaders(token),'Content-Type':mime,'x-upsert':'false'}, body:archivo
        });
        if (respuesta.ok) return ruta;
        const texto = await respuesta.text();let cuerpo=null;try{cuerpo=texto?JSON.parse(texto):null}catch(_){cuerpo=texto}
        const error = new Error(cuerpo?.message || cuerpo?.error || `No se pudo cargar la evidencia (HTTP ${respuesta.status}).`);error.status=respuesta.status;throw error;
    };
    try{return await subir();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return subir();}
}

async function supabaseEliminarEvidenciaArmamento(ruta) {
    if (!ruta) return;
    let token = await supabaseTokenVigente();
    const eliminar = () => supabasePeticion(`/storage/v1/object/weapon-evidence/${supabaseRutaStorage(ruta)}`, {method:'DELETE',headers:supabaseHeaders(token)});
    try{return await eliminar();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return eliminar();}
}

async function supabaseRegistrarEvidenciaArmamento(weaponId, tipo, ruta) {
    return supabaseRpc('set_weapon_evidence_paths', {
        p_weapon_id:weaponId,
        p_credential_storage_path:tipo==='credential'?ruta:null,
        p_photo_storage_path:tipo==='photo'?ruta:null
    });
}

async function supabaseRpcStorageFirmadaEnBucket(bucket, ruta, segundos) {
    let token = await supabaseTokenVigente();
    const crear = () => supabasePeticion(
        `/storage/v1/object/sign/${encodeURIComponent(bucket)}/${supabaseRutaStorage(ruta)}`,
        { method: 'POST', headers: supabaseHeaders(token, true), body: JSON.stringify({ expiresIn: segundos }) }
    );
    try { return await crear(); }
    catch (error) {
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return crear();
    }
}

async function supabaseRpcStorageFirmada(ruta, segundos) {
    let token = await supabaseTokenVigente();
    const crear = () => supabasePeticion(
        `/storage/v1/object/sign/weapon-guides/${supabaseRutaStorage(ruta)}`,
        { method: 'POST', headers: supabaseHeaders(token, true), body: JSON.stringify({ expiresIn: segundos }) }
    );
    try { return await crear(); }
    catch (error) {
        if (error.status !== 401) throw error;
        token = await supabaseRenovarSesion();
        return crear();
    }
}

// Migración 63: incidencias, justificantes y respaldos de asistencia.
async function supabaseSubirDocumentoAsistencia(archivo, categoria = 'justificantes') {
    const mime = String(archivo?.type || '').toLowerCase();
    const extensiones = {'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
    const extension = extensiones[mime];
    if (!extension) throw new Error('EL RESPALDO DEBE SER PDF, JPG, PNG O WEBP.');
    if (!archivo?.size || archivo.size > 10 * 1024 * 1024) throw new Error('EL RESPALDO NO PUEDE SUPERAR 10 MB.');
    const carpeta = String(categoria || 'documentos').toLowerCase().replace(/[^a-z0-9-]+/g,'-');
    const ruta = `${carpeta}/${new Date().toISOString().slice(0,7)}/${crypto.randomUUID()}.${extension}`;
    let token = await supabaseTokenVigente();
    const subir = async () => {
        const respuesta = await fetch(`${SUPABASE_URL}/storage/v1/object/attendance-documents/${supabaseRutaStorage(ruta)}`, {
            method:'POST', headers:{...supabaseHeaders(token),'Content-Type':mime,'x-upsert':'false'}, body:archivo
        });
        if (respuesta.ok) return ruta;
        const texto=await respuesta.text();let cuerpo=null;try{cuerpo=texto?JSON.parse(texto):null}catch(_){cuerpo=texto}
        const error=new Error(cuerpo?.message||cuerpo?.error||`NO SE PUDO SUBIR EL RESPALDO (HTTP ${respuesta.status}).`);error.status=respuesta.status;throw error;
    };
    try{return await subir();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return subir();}
}

async function supabaseEliminarDocumentoAsistencia(ruta) {
    if (!ruta) return;
    let token=await supabaseTokenVigente();
    const eliminar=()=>supabasePeticion(`/storage/v1/object/attendance-documents/${supabaseRutaStorage(ruta)}`,{method:'DELETE',headers:supabaseHeaders(token)});
    try{return await eliminar();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return eliminar();}
}

async function supabaseUrlFirmadaDocumentoAsistencia(ruta,segundos=300) {
    const respuesta=await supabaseRpcStorageFirmadaEnBucket('attendance-documents',ruta,segundos);
    const firmada=respuesta?.signedURL||respuesta?.signedUrl||'';
    if(!firmada)throw new Error('NO SE PUDO ABRIR EL RESPALDO.');
    return firmada.startsWith('http')?firmada:`${SUPABASE_URL}/storage/v1${firmada}`;
}

function supabaseCargarOperacionesAsistencia(periodId=null){return supabaseRpc('get_attendance_operations_workspace',{p_period_id:periodId});}
function supabaseGuardarIncidenciaAsistencia(payload){return supabaseRpc('save_attendance_incident_coverage',{p_payload:payload});}
function supabaseGuardarCoberturaAsistenciaV2(payload){return supabaseRpc('create_attendance_coverage_v2',{p_payload:payload});}
function supabaseGuardarTurnoExtraAsistencia(payload){return supabaseRpc('save_attendance_extra_shift',{p_payload:payload});}
function supabaseFinalizarCoberturaAsistencia(coverageId,fecha,motivo){return supabaseRpc('finish_attendance_coverage_v2',{p_coverage_id:coverageId,p_effective_end_date:fecha,p_reason:motivo});}
function supabaseAdjuntarJustificanteAsistencia(incidentId,ruta){return supabaseRpc('attach_attendance_incident_document',{p_incident_id:incidentId,p_document_path:ruta});}
function supabaseAdjuntarDocumentoLlamado(warningId,ruta){return supabaseRpc('attach_personnel_warning_document',{p_warning_id:warningId,p_document_path:ruta});}

async function supabaseConfirmarLlegadaArmamento(loteId, fecha = new Date().toISOString(), observacion = '') {
    return supabaseRpc('receive_weapon_batch', {
        p_batch_id: loteId,
        p_received_at: fecha,
        p_observation: observacion || null
    });
}

async function supabaseConfirmarLlegadaDesdeInventario(armaId, fecha = new Date().toISOString(), observacion = '') {
    return supabaseRpc('receive_current_weapon_at_destination', {
        p_weapon_id: armaId,
        p_received_at: fecha,
        p_observation: observacion || null
    });
}

async function supabaseListarGuiasPendientesArmamento() {
    const respuesta = await supabaseRpc('list_pending_weapon_guides');
    return Array.isArray(respuesta) ? respuesta : [];
}

async function supabaseSubsanarGuiaArmamento(codigoActa, ruta) {
    return supabaseRpc('attach_pending_weapon_guide', {
        p_act_code: codigoActa,
        p_guide_storage_path: ruta
    });
}

async function supabaseIniciarRetornoArmamento(payload) {
    return supabaseRpc('start_weapon_return', { p_payload: payload });
}

async function supabaseEnviarEntreRastrillos(payload) {
    return supabaseRpc('start_weapon_storage_transfer', { p_payload: payload });
}

async function supabaseSubsanarDestinoArmamento(payload) {
    return supabaseRpc('admin_retarget_weapons_in_transit', { p_payload: payload });
}

function supabaseIntercambiarArmamentoProyectos(payload) {
    return supabaseRpc('internal_swap_project_weapons', { p_payload: payload });
}

function supabaseCargarControlDiarioArmamento(mes = null) {
    return supabaseRpc('get_weapon_daily_control_workspace', { p_month: mes });
}

function supabaseGuardarControlDiarioArmamento(payload) {
    return supabaseRpc('save_weapon_daily_control', { p_payload: payload });
}

function supabaseEliminarControlDiarioArmamento(weaponId, fecha) {
    return supabaseRpc('delete_weapon_daily_control', { p_weapon_id: weaponId, p_control_date: fecha });
}

function supabaseCargarResumenOpe() {
    return supabaseRpc('get_operations_summary_workspace');
}

function supabaseCargarSedesProvinciales() { return supabaseRpc('get_province_office_workspace'); }
function supabaseGuardarSedeProvincial(payload) { return supabaseRpc('save_province_office',{p_payload:payload}); }
function supabaseRenovarDocumentoSede(payload) { return supabaseRpc('renew_province_office_permit',{p_payload:payload}); }

async function supabaseSubirDocumentoSede(archivo, officeId) {
    const mime=String(archivo?.type||'').toLowerCase(),extension=String(archivo?.name||'').split('.').pop().toLowerCase();
    if(mime!=='application/pdf'&&extension!=='pdf')throw new Error('EL DOCUMENTO DE LA SEDE DEBE SER PDF.');
    if(!archivo?.size||archivo.size>10*1024*1024)throw new Error('EL DOCUMENTO NO PUEDE SUPERAR 10 MB.');
    const ruta=`province-offices/${officeId}/permits/${crypto.randomUUID()}.pdf`;
    let token=await supabaseTokenVigente();
    const subir=async()=>{const respuesta=await fetch(`${SUPABASE_URL}/storage/v1/object/project-documents/${supabaseRutaStorage(ruta)}`,{method:'POST',headers:{...supabaseHeaders(token),'Content-Type':'application/pdf','x-upsert':'false'},body:archivo});if(respuesta.ok)return ruta;const texto=await respuesta.text();let cuerpo=null;try{cuerpo=texto?JSON.parse(texto):null}catch(_){cuerpo=texto}const error=new Error(cuerpo?.message||cuerpo?.error||`NO SE PUDO SUBIR EL DOCUMENTO (HTTP ${respuesta.status}).`);error.status=respuesta.status;throw error;};
    try{return await subir();}catch(error){if(error.status!==401)throw error;token=await supabaseRenovarSesion();return subir();}
}

async function supabaseAbrirDocumentoSede(ruta){const url=await supabaseUrlFirmadaDocumentoProyecto(ruta,300);window.open(url,'_blank','noopener');}

function supabaseImportarHistoricoProyectos(filas) {
    return supabaseRpc('import_archived_project_history', { p_rows: filas });
}

function supabasePrevisualizarCierreArmamento(periodId = null) {
    return supabaseRpc('preview_weapon_month_closure', { p_period_id: periodId });
}

function supabaseCerrarMesArmamento(periodId, confirmacion, reportesGenerados = false) {
    return supabaseRpc('close_weapon_control_month', {
        p_period_id: periodId,
        p_confirmation: confirmacion,
        p_reports_generated: Boolean(reportesGenerados)
    });
}
