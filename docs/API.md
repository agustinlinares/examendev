# Contrato de la API de ExamenDev

Este documento describe la API que espera el frontend. Mientras no exista, la app usa
servicios simulados (`frontend/src/api/mock`) que guardan usuarios y puntuaciones en el navegador
y respetan exactamente este mismo contrato.

## Conectar el frontend con la API

Crea `frontend/.env.local`:

```
VITE_API_URL=http://localhost:3000/api
```

Con esa variable, `frontend/src/api/*.js` deja de usar el mock y llama a la API real. No hay que
tocar ningún componente.

## Convenciones

- Todas las peticiones y respuestas son JSON.
- Autenticación con JWT en la cabecera `Authorization: Bearer <token>`.
- Errores: código HTTP adecuado y cuerpo `{ "mensaje": "Texto para el usuario", "campo": "email" }`.
  `campo` es opcional e indica qué campo del formulario marcar en rojo.
- Fechas en ISO 8601 (`2026-11-08T17:30:00.000Z`).
- CORS habilitado para el origen del frontend (`http://localhost:5173` en desarrollo).

## Tipos

```ts
Usuario        = { id, nick, email, rol, modulos_asignados: string[], avatar, creado } // datos privados (solo el propio usuario)
UsuarioPublico = { id, nick, avatar }                                                  // lo que ven los demás en el ranking
Partida        = { id, moduloId, puntos, aciertos, total, rachaMax, segundos, fecha }
Estadisticas   = {
  puntos, partidas, mejorPartida, mejorRacha,                  // mejorRacha: aciertos seguidos en una partida
  rachaDias,                                                    // días seguidos jugando (hasta hoy o ayer)
  aciertos, preguntas, perfectas, modulosJugados,
  ciclosJugados: ["DAM", "DAW", ...]
}
FilaRanking    = { posicion, usuario: UsuarioPublico, puntos, partidas, mejorRacha }
```

- `rol` es `'usuario' | 'editor' | 'admin'`.
- `modulos_asignados`: array de IDs de módulo (`string[]`) asignados al editor (leído siempre de BD, nunca del JWT). Para `usuario` y `admin` es `[]`.

`avatar` es uno de: `zorro, buho, pulpo, lobo, panda, tigre, ballena, rana, cohete, unicornio, dragon, pinguino`.
`moduloId` es el `id` de `frontend/src/data/modulos.js` (por ejemplo `programacion`, `redes-locales`).

## Autenticación

| Método | Ruta | Cuerpo | Respuesta |
|---|---|---|---|
| POST | `/auth/registro` | `{ nick, email, password }` | `201 { token, usuario: Usuario }` |
| POST | `/auth/login` | `{ email, password }` | `200 { token, usuario: Usuario }` |
| GET | `/auth/yo` | — (con token) | `200 Usuario` |
| DELETE | `/auth/me` (alias `/auth/yo`) | — (con token) | `200 { ok: true, mensaje }` (borra cuenta y datos; `409` si es el último admin) |
| POST | `/auth/recuperar` | `{ email }` | `200 { enviado: true }` |
| POST | `/auth/restablecer` | `{ token, password }` | `200 { ok: true }` |

- `nick`: 3–20 caracteres, letras, números, `_`, `.` o `-`. Único (sin distinguir mayúsculas).
- `password`: mínimo 8 caracteres, con al menos una letra y un número (lo valida también el frontend).
- Registro duplicado: `409` con `campo: "nick"` o `campo: "email"`.
- Login incorrecto: `401` con un mensaje genérico (no revelar si el correo existe).
- `/auth/recuperar` responde siempre `200` exista o no la cuenta, y envía un correo con un
  enlace a `<frontend>/restablecer?token=<token>`. El token caduca a los 30 minutos y es de un solo uso.
- `/auth/yo` con token caducado o inválido: `401` (el frontend cierra la sesión).

## Perfil

| Método | Ruta | Cuerpo | Respuesta |
|---|---|---|---|
| GET | `/usuarios/yo/perfil` | — | `200 { usuario: Usuario, estadisticas: Estadisticas, ultimasPartidas: Partida[] (5 más recientes) }` |
| PATCH | `/usuarios/yo` | `{ nick?, avatar? }` | `200 Usuario` |

Los **logros** no los guarda el backend: el frontend los calcula a partir de `estadisticas`
(`frontend/src/utils/logros.js`).

## Puntuaciones y ranking

| Método | Ruta | Cuerpo / query | Respuesta |
|---|---|---|---|
| POST | `/trivia/iniciar` | `{ moduloId, tema?, cantidad? }` (con token) | `201 { sesionId, moduloId, iniciadaEn, segundosPorPregunta, preguntas }` (sin respuestas; máx. 3/min) |
| POST | `/trivia/:sesionId/mostrar` | `{ pregunta_id }` (con token) | `200 { indice, segundosPorPregunta }` — el navegador avisa de que enseña la pregunta que toca; desde ese momento el servidor cuenta su tiempo |
| POST | `/trivia/:sesionId/comprobar` | `{ pregunta_id, opcion_id? \| opcion_texto? }` (con token) | `200 { pregunta_id, indice, es_correcta, fuera_de_tiempo, tiempo_segundos, opcion_correcta_id, opcion_correcta_texto, explicacion, dificultad }` |
| POST | `/puntuaciones` | `{ sesionId, moduloId }` (con token) | `201 { partida: Partida, posicionGlobal, mejorMarcaAnterior, nuevaMejorMarca, detalle }` (`409` si la sesión ya se envió) |
| GET | `/ranking` | `?tipo=global\|modulo\|semanal&moduloId=&ciclo=&limite=50` (con token) | `200 { filas: FilaRanking[], total, miPosicion: FilaRanking \| null }` |

Flujo de una partida de trivia (el servidor manda; el navegador solo enseña y avisa):

1. `POST /trivia/iniciar` reparte las preguntas sin respuestas.
2. Para cada pregunta, en orden: `POST /trivia/:sesionId/mostrar` al enseñarla y `POST /trivia/:sesionId/comprobar` al responder.
   Cada pregunta se responde **una sola vez y en orden** (`409` si se repite o se salta). El servidor guarda la opción y mide el
   tiempo desde `mostrar`; si pasan más de 20 s (+3 s de margen por la red), cuenta como agotada. Si el navegador no avisa con
   `mostrar`, el tiempo se mide desde la respuesta anterior.
3. `POST /puntuaciones` cierra la partida y la puntúa **solo con lo que guardó el servidor**: las preguntas sin responder cuentan
   como agotadas y cualquier `respuestas` que envíe el navegador se ignora (se acepta por compatibilidad).

Ranking (solo cuentan las partidas de **trivia**; práctica, examen y repaso no puntúan en el ranking):

- En cada módulo cuenta la **mejor partida** de cada usuario. Jugar más no suma; jugar mejor, sí.
- Las partidas de trivia solo se crean por `/trivia/iniciar` y `/puntuaciones`: las rutas de estudio (`POST /progreso/intento`, hasta 200 preguntas, y `POST /partidas`) solo admiten `practica`, `simulacro` y `repaso` (`400` con `trivia`).
- `tipo=global`: suma de la mejor partida de cada módulo.
- `tipo=modulo`: la mejor partida en `moduloId` (obligatorio en este tipo).
- `tipo=semanal`: como el global, pero solo con partidas desde el lunes a las 00:00 de la semana actual.
- `ciclo` (opcional, para `global` y `semanal`): solo módulos de ese ciclo (`DAM`, `DAW`, `ASIR`, `SMR`).
- `FilaRanking` incluye `partidas` (partidas jugadas) y `modulos` (módulos con alguna partida).
- Orden: puntos descendente; en empate, mejor racha descendente.
- `miPosicion`: la fila del usuario autenticado aunque no esté en el top (`null` si no hay token o no ha jugado).

### Reglas de puntos (las aplica el frontend; el backend puede validarlas)

- 20 preguntas, 20 segundos por pregunta.
- Acierto: 100 puntos + bonus de rapidez de hasta 50 (proporcional al tiempo restante).
- Multiplicador de racha: ×1,5 desde 3 aciertos seguidos, ×2 desde 5.
- Fallo o tiempo agotado: 0 puntos y la racha vuelve a 0.
- Máximo teórico por partida: 20 × 150 × 2 ≈ 5.250 (las primeras preguntas no llevan multiplicador).
  El backend puede rechazar con `400` partidas con `puntos` imposibles o `aciertos > total`.

## Catálogo público

| Método | Ruta | Query | Respuesta |
|---|---|---|---|
| GET | `/ciclos` | `?todos=true` (opcional) | `200 Ciclo[]` |
| GET | `/modulos` | `?ciclo=dam&curso=1&incluir_inactivos=true` | `200 Modulo[]` (incluye `temas` y `total_preguntas`) |
| GET | `/certificaciones` | `?todas=true` (opcional) | `200 Certificacion[]` |
| GET | `/temas` | `?modulo_id=programacion` o `?certificacion_id=az-900` | `200 Tema[]` |
| GET | `/preguntas` | `?modulo_id=&certificacion_id=&tema_id=&modo=practica\|repaso&cantidad=10` | `200 PreguntaPublica[]` (sin `es_correcta`) |
| GET | `/catalogo-completo` | — | `200 { ciclos, modulos (incluye hojaRutaMarkdown), preguntasPorModulo }` |

## Panel de administración y edición (`/admin/*`)

Todas las rutas bajo `/admin/*` (también disponibles como `/api/admin/*`) requieren `Authorization: Bearer <token>`.

- Un `usuario` normal recibe `403` en todas las rutas `/admin/*`.
- Los permisos de un `editor` se consultan en `editor_modulos` en cada petición (nunca del JWT). Si intenta acceder a un módulo no asignado o a una certificación, recibe `403`:
  ```json
  {
    "mensaje": "Este módulo no está asignado a tu cuenta.",
    "error": "Módulo fuera de tus asignaciones."
  }
  ```
- Un `admin` tiene acceso completo a todos los módulos, certificaciones, usuarios y auditoría.

### Sesión y módulos del editor

| Método | Ruta | Quién | Respuesta |
|---|---|---|---|
| GET | `/admin/yo` | editor, admin | `200 { ok: true, usuario: { id, nick, email, rol, modulos_asignados: string[] } }` |
| GET | `/admin/mis-modulos` | editor, admin | `200 { modulos: ModuloPanel[] }` (admin: todos; editor: solo los asignados) |
| GET | `/admin/modulos` | admin | `200 { modulos: ModuloAdmin[] }` (incluye `editores: { id, nick, email }[]` y `sin_editor: boolean`) |

Forma de `ModuloPanel` (en `GET /admin/mis-modulos`):
```json
{
  "id": "programacion",
  "nombre": "Programación",
  "descripcion": "...",
  "hoja_ruta_md": "# Hoja de ruta...",
  "tiene_hoja_ruta": true,
  "activo": true,
  "curso": 1,
  "ciclos": ["DAM", "DAW"],
  "total_preguntas": 60,
  "preguntas_activas": 58,
  "total_temas": 5,
  "temas": [
    { "id": 1, "orden": 1, "nombre": "Fundamentos", "total_preguntas": 12 }
  ]
}
```

### Edición de módulos, temas y estadísticas

| Método | Ruta | Quién | Cuerpo | Respuesta |
|---|---|---|---|---|
| PATCH | `/admin/modulos/:id` | editor del módulo, admin | `{ descripcion?: string \| null, hoja_ruta_md?: string \| null }` (máx. 100.000 caracteres) | `200 { ok: true, modulo }` |
| POST | `/admin/modulos/:id/temas` | editor del módulo, admin | `{ nombre: string, orden?: number }` | `201 { ok: true, tema }` |
| PATCH | `/admin/modulos/:id/temas` | editor del módulo, admin | `{ temas: [{ id: number, orden: number, nombre?: string }] }` | `200 { ok: true, temas }` |
| PATCH | `/admin/modulos/:id/temas/:temaId` | editor del módulo, admin | `{ nombre?: string, orden?: number }` | `200 { ok: true, tema }` |
| DELETE | `/admin/modulos/:id/temas/:temaId` | editor del módulo, admin | — | `200 { ok: true, id, mensaje }` o `409` si tiene preguntas |
| GET | `/admin/modulos/:id/estadisticas` | editor del módulo, admin | — | `200 { modulo_id, nombre, resumen, por_tema, preguntas_mas_falladas }` |

Dos temas del mismo módulo no pueden tener el mismo `orden`. Para intercambiarlos, envía los dos en `PATCH /admin/modulos/:id/temas`. Un orden ya ocupado (al crear, al cambiar uno o repetido en la lista) responde `409 { mensaje, error, campo: "orden" }`.

Forma de `GET /admin/modulos/:id/estadisticas`:
```json
{
  "modulo_id": "programacion",
  "nombre": "Programación",
  "resumen": {
    "total_respuestas": 120,
    "total_aciertos": 84,
    "total_fallos": 36,
    "porcentaje_acierto": 70.0,
    "preguntas_respondidas": 42
  },
  "por_tema": [
    {
      "tema_id": 1,
      "orden": 1,
      "nombre": "Fundamentos",
      "total_preguntas": 12,
      "total_respuestas": 30,
      "aciertos": 21,
      "fallos": 9,
      "porcentaje_acierto": 70.0
    }
  ],
  "preguntas_mas_falladas": [
    {
      "id": "prog-01",
      "tema_id": 1,
      "tema_nombre": "Fundamentos",
      "enunciado": "...",
      "dificultad": "media",
      "total_respuestas": 15,
      "aciertos": 5,
      "fallos": 10,
      "porcentaje_acierto": 33.3
    }
  ]
}
```

### Gestión de preguntas

| Método | Ruta | Quién | Cuerpo / Query | Respuesta |
|---|---|---|---|---|
| GET | `/admin/preguntas` | editor, admin | `?modulo_id=&certificacion_id=&tema_id=&activa=todas\|true\|false&q=&pagina=1&limite=25` | `200 { preguntas, total, pagina, limite, paginas }` |
| POST | `/admin/preguntas` | editor del módulo, admin | `{ modulo_id?, certificacion_id?, tema_id, enunciado, codigo?, explicacion?, dificultad?, activa?, opciones: [{ texto, es_correcta }] }` | `201 { mensaje, pregunta }` |
| PATCH | `/admin/preguntas/:id` | editor del módulo, admin | `{ tema_id?, enunciado, codigo?, explicacion?, dificultad?, activa?, opciones: [{ id?, texto, es_correcta }] }` | `200 { ok: true, mensaje, pregunta }` |
| PATCH | `/admin/preguntas/:id/estado` | editor del módulo, admin | `{ activa: boolean }` | `200 { ok: true, pregunta: { id, activa } }` |
| DELETE | `/admin/preguntas/:id` | editor del módulo, admin | — | `200 { ok: true, id, mensaje }` |

Notas importantes:
- Un editor sin módulos asignados recibe `{ preguntas: [], total: 0, pagina, limite, paginas: 1 }` en `GET /admin/preguntas`.
- `PATCH /admin/preguntas/:id` es **parcial**: solo cambia los campos que envías (`tema_id`, `enunciado`, `codigo`, `explicacion`, `dificultad`, `activa`, `opciones`). Los que no envías se conservan; para borrar el código o la explicación, envíalos como `null`. Un cuerpo vacío responde `400`.
- Al editar una pregunta (`PATCH /admin/preguntas/:id`), envía el `id` de cada opción existente dentro de `opciones` para que se actualicen in-place y se conserve el histórico `respuestas.opcion_id`.
- Las opciones deben tener entre 2 y 6 elementos con exactamente una `es_correcta: true`.

### Gestión de usuarios y auditoría (solo admin)

| Método | Ruta | Cuerpo / Query | Respuesta |
|---|---|---|---|
| GET | `/admin/usuarios` | `?rol=todos\|usuario\|editor\|admin&sin_modulos=true&q=&pagina=1&limite=25` | `200 { usuarios (incluye modulos_asignados: string[]), total, pagina, limite, paginas }` |
| PATCH | `/admin/usuarios/:id/rol` | `{ rol: "usuario" \| "editor" \| "admin" }` | `200 { ok: true, usuario: { id, nick, email, rol, modulos_asignados } }` |
| PUT | `/admin/usuarios/:id/modulos` | `{ modulos: ["programacion", ...] }` | `200 { ok: true, usuario, modulos_asignados: string[] }` |
| PATCH | `/admin/usuarios/:id/nick` | `{ nick: string }` | `200 { ok: true, usuario }` |
| DELETE | `/admin/usuarios/:id` | — | `200 { ok: true, id, mensaje }` |
| GET | `/admin/auditoria` | `?modulo_id=&accion=&pagina=1&limite=30` | `200 { eventos, total, pagina, limite, paginas }` |

- Al bajar a un editor a `usuario` (o subirlo a `admin`) mediante `PATCH /admin/usuarios/:id/rol`, se borran automáticamente sus filas en `editor_modulos` dentro de la misma transacción.
- `PUT /admin/usuarios/:id/modulos` valida que el usuario exista, tenga rol `editor` y todos los IDs de módulo existan en `modulos`, reemplazando sus asignaciones en una transacción.
