# AKARI Sushi

Aplicación web completa y panel de administración para **AKARI Sushi** (cocina japonesa contemporánea). Construida con HTML5 semántico, CSS3 moderno, JavaScript modular en el cliente y servidor HTTP en Node.js sin dependencias externas, con persistencia atómica en JSON y pruebas automatizadas con `node:test`.

## Características principales

- **Sitio público responsivo** ([index.html](index.html)):
  - Catálogo dinámico de **Platos del día** con filtrado por categoría (`Rolls`, `Nigiris`, `Combinados`, `Entradas`, `Bebidas`) y buscador instantáneo insensible a acentos.
  - **Carrito de pedido interactivo** persistente en `localStorage`, con ajuste de cantidades, eliminación individual/total, modalidad (*Retiro en local* o *Delivery*), notas y envío directo formateado a **WhatsApp**.
  - Descarga directa de la **Carta en PDF** y visualización/descarga de **Promociones** con imagen JPG.
  - Asistente virtual rápido, accesibilidad con `aria-live`, navegación por teclado y diseño optimizado para impresión.
- **Panel de administración** ([views/admin.html](views/admin.html)):
  - Resumen en tiempo real de platos visibles/disponibles, promociones activas, estado de carta PDF y WhatsApp.
  - Gestión completa de **Información de contacto**, **Carta en PDF** (subida, vista previa, descarga y eliminación) y **CRUD** de platos y promociones con acciones rápidas de disponibilidad/visibilidad.
  - Subida, vista previa y eliminación de imágenes JPG para promociones.
- **Seguridad y producción** ([server.js](server.js)):
  - Autenticación con comparación en tiempo constante (`timingSafeEqual` sobre SHA-256), cookies `HttpOnly; SameSite=Strict`, protección CSRF mediante cabecera personalizada y limitación de intentos de login por IP.
  - Validación de firmas binarias reales para archivos PDF (`%PDF-...%%EOF`) y JPEG (`FFD8FF...FFD9`).
  - Cabeceras `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Permissions-Policy`, `ETag` / `304 Not Modified` y endpoint de salud `/api/health`.

## Requisitos

- **Node.js 20 o superior** (sin `npm install` requerido; cero dependencias de terceros).

## Ejecutar en local

1. Copiá el archivo de ejemplo de variables de entorno si querés configurarlo por archivo, o definí `ADMIN_KEY` en tu terminal:

```powershell
Copy-Item .env.example .env
# Editá .env con tu ADMIN_KEY o definila en la sesión:
$env:ADMIN_KEY = Read-Host 'Elegí la clave del panel' -MaskInput
npm start
```

2. Abrí [http://127.0.0.1:3000](http://127.0.0.1:3000) para ver la web pública o [http://127.0.0.1:3000/admin](http://127.0.0.1:3000/admin) para acceder al panel.

## Pruebas y verificación

```powershell
npm run check
npm test
```

## GitHub Pages (sitio estático)

GitHub Pages muestra el sitio desde `index.html` en la raíz. La versión estática carga los productos y promociones de muestra desde `data/catalog.seed.json`; no ejecuta el servidor ni permite que el panel guarde cambios compartidos. El panel de administración está en preparación.

Para administrar el menú y las promociones en un sitio publicado, hace falta desplegar también un backend Node.js con almacenamiento persistente. El despliegue dinámico se describe más abajo.

## Estructura del proyecto

| Ruta | Contenido |
| --- | --- |
| `server.js` | Servidor HTTP Node.js, seguridad, API REST y gestión de archivos multimedia. |
| `index.html` | Página pública compatible con GitHub Pages y el servidor Node.js. |
| `views/` | Página HTML del panel de administración. |
| `public/css/` | Hoja de estilos responsiva con variables de tema y soporte de impresión. |
| `public/js/` | Lógica cliente del catálogo, carrito y panel administrativo. |
| `public/img/` | Imágenes WebP conceptuales y favicon SVG. |
| `data/` | Catálogo inicial (`catalog.seed.json`), base persistente (`catalog.json`) y archivos subidos (`.media/`). |
| `test/` | Pruebas de integración de API, autenticación, seguridad y archivos. |

## Despliegue en producción (versión dinámica)

> GitHub Pages solo aloja sitios estáticos y no ejecuta `server.js`. Para la versión dinámica completa (catálogo editable, panel `/admin` y subida de PDF/JPG), desplegá el proyecto en un entorno con Node.js 20+ (por ejemplo Render, Railway, Fly.io o un servidor con Docker).

Variables recomendadas en producción:

- `ADMIN_KEY`: clave robusta de al menos 12 caracteres.
- `HOST=0.0.0.0` y `PORT=3000` (o el puerto asignado por la plataforma).
- `AKARI_DATA`: ruta persistente en un volumen (ej. `/data/catalog.json`) para conservar catálogo, PDF y fotos entre reinicios.
- `SITE_URL`: origen HTTPS público (ej. `https://akari.example`).
- `TRUST_PROXY=1` y `SECURE_COOKIE=1` si corre detrás de un proxy inverso TLS.
- `ALLOW_INDEXING=1` cuando quieras habilitar la indexación en buscadores.

También podés construir y ejecutar con Docker usando el [Dockerfile](Dockerfile) incluido:

```bash
docker build -t akari-sushi .
docker run -d -p 3000:3000 -e ADMIN_KEY="tu-clave-segura-larga" -e AKARI_DATA="/app/data/catalog.json" -v akari_data:/app/data akari-sushi
```

## Variables de entorno

| Variable | Uso |
| --- | --- |
| `ADMIN_KEY` | Clave obligatoria para iniciar sesión en `/admin`. |
| `HOST` / `PORT` | Dirección y puerto de escucha (por defecto `127.0.0.1` y `3000`). |
| `AKARI_DATA` | Ruta opcional al JSON persistente; los archivos subidos se almacenan junto a él en `<archivo>.media/`. |
| `SITE_URL` | Origen público completo (ej. `https://akari.example`) para canonical, Open Graph y `sitemap.xml`. |
| `ALLOW_INDEXING` | Con valor `1` (junto con `SITE_URL`), habilita la indexación en buscadores. |
| `SECURE_COOKIE` | Con valor `1`, fuerza el atributo `Secure` en cookies y activa `Strict-Transport-Security`. |
| `TRUST_PROXY` | Con valor `1`, utiliza `X-Forwarded-For` para el control de intentos detrás de un proxy inverso. |
