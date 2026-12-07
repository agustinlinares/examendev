import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';

const JWT_SECRET = process.env.JWT_SECRET || 'examendev_clave_secreta_super_segura_2026';

// Busca al usuario en PostgreSQL únicamente a partir del id firmado en el JWT
async function resolverUsuarioEnBd(payload) {
  if (!payload?.id) return null;

  const resId = await query(
    'SELECT id, nick, email, rol FROM usuarios WHERE id = $1 LIMIT 1',
    [payload.id]
  );
  return resId.rowCount > 0 ? resId.rows[0] : null;
}

// Middleware obligatorio para rutas privadas (ej. GET /perfil, POST /puntuaciones, GET /ranking)
export async function verificarToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      mensaje: 'Tienes que iniciar sesión.',
      error: 'No autorizado. Debes iniciar sesión (falta token Bearer).',
    });
  }

  const token = authHeader.split(' ')[1];
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({
      mensaje: 'La sesión ha caducado. Vuelve a iniciar sesión.',
      error: 'Token inválido o sesión expirada.',
    });
  }

  try {
    const usuarioBd = await resolverUsuarioEnBd(payload);
    if (!usuarioBd) {
      return res.status(401).json({
        mensaje: 'La sesión ha caducado. Vuelve a iniciar sesión.',
        error: 'Token inválido o sesión expirada.',
      });
    }

    req.usuario = usuarioBd;
    req.tokenVerificado = true;
    return next();
  } catch (err) {
    console.error('Error verificando usuario en BD:', err);
    return res.status(500).json({
      mensaje: 'Error interno al verificar la sesión.',
      error: 'Error al consultar el usuario en la base de datos.',
    });
  }
}

// Middleware opcional (ej. en GET /preguntas o GET /progreso)
export async function tokenOpcional(req, _res, next) {
  req.usuario = null;
  req.tokenVerificado = false;

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }

  const token = authHeader.split(' ')[1];
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return next();
  }

  try {
    const usuarioBd = await resolverUsuarioEnBd(payload);
    if (usuarioBd) {
      req.usuario = usuarioBd;
      req.tokenVerificado = true;
    }
  } catch (err) {
    console.error('Error verificando usuario opcional en BD:', err);
  }

  return next();
}

// Middleware genérico por rol. Usar SIEMPRE después de verificarToken:
//   router.post('/admin/preguntas', verificarToken, soloEditorOAdmin, controlador)
//   router.patch('/admin/usuarios/:id/rol', verificarToken, soloAdmin, controlador)
// El rol se lee de la BD (no del JWT) y exige un JWT válido.
export function requerirRol(...rolesPermitidos) {
  return (req, res, next) => {
    if (!req.usuario || !req.tokenVerificado) {
      return res.status(401).json({
        mensaje: 'Tienes que iniciar sesión.',
        error: 'No autorizado. Se requiere un token válido.',
      });
    }
    if (!rolesPermitidos.includes(req.usuario.rol)) {
      return res.status(403).json({
        mensaje: 'No tienes permisos para realizar esta acción.',
        error: `Acceso restringido a: ${rolesPermitidos.join(', ')}.`,
      });
    }
    next();
  };
}

export const soloAdmin = requerirRol('admin');
export const soloEditorOAdmin = requerirRol('editor', 'admin');
