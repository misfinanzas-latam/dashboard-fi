// ══════════════════════════════════════════════════════
// SERVICE WORKER — Dashboard FI / Portal Asistencia
// ══════════════════════════════════════════════════════

const CACHE_NAME = 'dashboard-fi-v10';
// (v2026-12-10) Funcionar sin internet: la página y las librerías (Firebase, etc.) quedan
// guardadas en el teléfono. Las páginas se buscan primero en internet (para recibir
// actualizaciones) y si no hay señal se usa la copia guardada. Las librerías con versión
// fija se sirven desde la copia. Las consultas a la base de datos NO pasan por aquí
// (Firebase tiene su propia copia y su cola de envío).
const urlsToCache = [
  './',
  './index.html',
  './portal-asistencia.html',
  './uso-monitor.js?v=8',
  './manifest-asistencia.json',
  './icons/asistencia-192.png?v=2',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-auth-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-storage-compat.js',
  'https://www.gstatic.com/firebasejs/9.23.0/firebase-messaging-compat.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => Promise.all(urlsToCache.map(u => cache.add(u).catch(() => {}))))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.map(key => { if (key !== CACHE_NAME) return caches.delete(key); })
    ))
  );
  self.clients.claim();
});

function _esLibreriaFija(url) {
  return url.includes('gstatic.com/firebasejs/') || url.includes('cdnjs.cloudflare.com/ajax/libs/') ||
         url.includes('fonts.googleapis.com/css') || url.includes('fonts.gstatic.com/');
}

self.addEventListener('fetch', event => {
  const req = event.request, url = req.url;
  if (req.method !== 'GET') return;

  // Librerías con versión fija y tipografías: copia guardada primero
  if (_esLibreriaFija(url)) {
    event.respondWith(
      caches.match(req).then(r => r || fetch(req).then(resp => {
        if (resp && (resp.ok || resp.type === 'opaque')) { const c = resp.clone(); caches.open(CACHE_NAME).then(cache => cache.put(req, c)); }
        return resp;
      }))
    );
    return;
  }

  // Dejar pasar SIN TOCAR la base de datos y demás servicios de Google/Firebase
  if (url.includes('firestore.googleapis.com') || url.includes('googleapis.com') ||
      url.includes('firebaseio.com') || url.includes('firebaseapp.com') ||
      url.includes('gstatic.com') || url.includes('firebase')) {
    return;
  }

  // Solo archivos de este sitio
  if (new URL(url).origin !== self.location.origin) return;

  const esPagina = req.mode === 'navigate' || /\.html(\?|$)/.test(url) || /\/$/.test(new URL(url).pathname);
  if (esPagina) {
    // Internet primero (actualizaciones); sin señal, la copia guardada (sin importar ?empresa=…)
    event.respondWith(
      fetch(req).then(resp => {
        if (resp && resp.ok) { const c = resp.clone(); caches.open(CACHE_NAME).then(cache => cache.put(req.url.split('?')[0], c)); }
        return resp;
      }).catch(() => caches.match(req.url.split('?')[0]).then(r => r || caches.match(req, { ignoreSearch: true })).then(r => r || new Response('Sin conexión', { status: 503 })))
    );
    return;
  }

  // Otros archivos propios (íconos, monitor, manifiestos): copia guardada y se refresca en segundo plano
  event.respondWith(
    caches.match(req).then(r => {
      const red = fetch(req).then(resp => {
        if (resp && resp.ok) { const c = resp.clone(); caches.open(CACHE_NAME).then(cache => cache.put(req, c)); }
        return resp;
      }).catch(() => r || new Response('', { status: 503 }));
      return r || red;
    })
  );
});

// ══════════════════════════════════════════════════════
// NOTIFICACIONES PUSH (FCM)
// ══════════════════════════════════════════════════════
self.addEventListener('push', function(e) {
  if (!e.data) return;
  var data = {};
  try { data = e.data.json(); } catch(err) { data = { title: 'FISDC', body: e.data.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || 'FISDC', {
    body:    data.body || '',
    icon:    '/dashboard-fi/icon-192.png',
    badge:   '/dashboard-fi/icon-96.png',
    vibrate: [300, 100, 300],
    tag:     data.tag || 'fisdc-' + Date.now(),
    requireInteraction: false,
    data:    { url: data.url || '/dashboard-fi/' }
  }));
});

self.addEventListener('notificationclick', function(e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || '/dashboard-fi/';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf('dashboard-fi') >= 0 && 'focus' in list[i]) return list[i].focus();
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});

// ══════════════════════════════════════════════════════
// NOTIFICACIONES LOCALES (programadas)
// ══════════════════════════════════════════════════════
var _notifTimers = [];

self.addEventListener('message', function(e) {
  var msg = e.data;
  if (!msg || !msg.tipo) return;
  if (msg.tipo === 'PROGRAMAR_NOTIFS') _programarNotificaciones(msg.config);
  if (msg.tipo === 'CANCELAR_NOTIFS')  _cancelarTodos();
  if (msg.tipo === 'TEST') {
    self.registration.showNotification('🔔 FISDC — Notificaciones activas', {
      body: 'Las notificaciones están funcionando correctamente.',
      icon: '/dashboard-fi/icon-192.png',
      badge: '/dashboard-fi/icon-96.png',
      tag: 'test-' + Date.now(),
      vibrate: [200, 100, 200]
    });
  }
});

function _programarNotificaciones(config) {
  _cancelarTodos();
  if (!config || !config.esEmpleado) return;
  var hoy = new Date().toISOString().slice(0, 10);
  [
    { hora: config.horaEntrada    || '07:00', titulo: '🏢 Hora de marcar entrada',       cuerpo: 'Recuerda registrar tu entrada.', tag: 'entrada-' + hoy },
    { hora: config.horaAlmuerzo   || '12:00', titulo: '🍽️ Hora de almuerzo',             cuerpo: 'Marca tu salida a almuerzo.',    tag: 'alm-sal-' + hoy },
    { hora: config.horaRegresoAlm || '13:00', titulo: '↩️ ¿Ya regresaste?',              cuerpo: 'Marca tu regreso del almuerzo.', tag: 'alm-reg-' + hoy },
    { hora: config.horaSalida     || '16:45', titulo: '🏠 Recuerda marcar tu salida',     cuerpo: 'Registra tu salida antes de irte.', tag: 'salida-' + hoy }
  ].forEach(function(r) { _programarEn(r.hora, r.titulo, r.cuerpo, r.tag); });
}

function _programarEn(horaStr, titulo, cuerpo, tag) {
  var ahora = new Date();
  var partes = (horaStr || '08:00').split(':');
  var target = new Date(ahora);
  target.setHours(parseInt(partes[0]), parseInt(partes[1] || 0), 0, 0);
  var msHasta = target.getTime() - ahora.getTime();
  if (msHasta < 0) return;
  _notifTimers.push(setTimeout(function() {
    self.registration.showNotification(titulo, {
      body: cuerpo, icon: '/dashboard-fi/icon-192.png',
      badge: '/dashboard-fi/icon-96.png',
      vibrate: [300, 100, 300], tag: tag, requireInteraction: true
    });
  }, msHasta));
}

function _cancelarTodos() {
  _notifTimers.forEach(function(t) { clearTimeout(t); });
  _notifTimers = [];
}
