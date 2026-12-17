import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { query } from '../db/pool.js';
import { JWT_SECRET } from '../config/env.js';
import {
  correoConfigurado,
  enviarCorreoRecuperacion,
  obtenerUrlFrontend,
} from '../services/email.service.js';

function hashTokenRecuperacion(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
import { obtenerModulosAsignadosUsuario } from '../middlewares/auth.middleware.js';

export function formatearUsuario(u, modulosAsignados = []) {
  return {
    id: String(u.id),
    nick: u.nick,
    email: u.email,
    rol: u.rol || 'usuario',
    modulos_asignados: Array.isArray(modulosAsignados) ? modulosAsignados : [],
    avatar: u.avatar_url || 'zorro',
    avatar_url: u.avatar_url || 'zorro',
    ciclo_actual_id: u.ciclo_actual_id ?? null,
    puntos_totales: u.puntos_totales ?? 0,
    racha_actual: u.racha_actual ?? 0,
    mejor_racha: u.mejor_racha ?? 0,
    logros: u.logros ?? [],
    creado: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString(),
    created_at: u.created_at,
  };
}

export async function register(req, res) {
  try {
    const { nick, email, password, avatar, avatar_url, ciclo_actual_id } = req.body;
    const emailNorm = email.trim().toLowerCase();

    // Comprobar si el nick o email ya existen
    const existeNick = await query(
      'SELECT id FROM usuarios WHERE LOWER(nick) = LOWER($1)',
      [nick]
    );
    if (existeNick.rowCount > 0) {
      return res.status(409).json({
        mensaje: 'Ese nick ya está en uso.',
        error: 'Ese nick ya está en uso.',
        campo: 'nick',
      });
    }

    const existeEmail = await query(
      'SELECT id FROM usuarios WHERE LOWER(email) = LOWER($1)',
      [emailNorm]
    );
    if (existeEmail.rowCount > 0) {
      return res.status(409).json({
        mensaje: 'Ya existe una cuenta con ese correo.',
        error: 'Ya existe una cuenta con ese correo.',
        campo: 'email',
      });
    }

    const password_hash = await bcrypt.hash(password, 10);
    const avatarFinal = avatar || avatar_url || 'zorro';

    const resultado = await query(
      `INSERT INTO usuarios (nick, email, password_hash, avatar_url, ciclo_actual_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, nick, email, rol, avatar_url, ciclo_actual_id, puntos_totales, racha_actual, mejor_racha, logros, created_at`,
      [nick, emailNorm, password_hash, avatarFinal, ciclo_actual_id ?? null]
    );

    const usuario = formatearUsuario(resultado.rows[0]);
    const token = jwt.sign(
      { id: Number(resultado.rows[0].id), nick: usuario.nick, email: usuario.email, rol: usuario.rol },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      mensaje: 'Usuario registrado correctamente',
      token,
      usuario,
    });
  } catch (err) {
    console.error('Error en register:', err);
    return res.status(500).json({
      mensaje: 'Error interno al registrar el usuario',
      error: 'Error interno al registrar el usuario',
    });
  }
}

export async function login(req, res) {
  try {
    const { email, password } = req.body;

    const resultado = await query(
      `SELECT id, nick, email, rol, password_hash, avatar_url, ciclo_actual_id,
              puntos_totales, racha_actual, mejor_racha, logros, created_at
       FROM usuarios
       WHERE LOWER(email) = LOWER($1)`,
      [email.trim()]
    );

    if (resultado.rowCount === 0) {
      return res.status(401).json({
        mensaje: 'Correo o contraseña incorrectos.',
        error: 'Correo o contraseña incorrectos.',
      });
    }

    const fila = resultado.rows[0];
    const passwordValida = await bcrypt.compare(password, fila.password_hash);
    if (!passwordValida) {
      return res.status(401).json({
        mensaje: 'Correo o contraseña incorrectos.',
        error: 'Correo o contraseña incorrectos.',
      });
    }

    const modulosAsignados = await obtenerModulosAsignadosUsuario(fila.id, fila.rol);
    const usuario = formatearUsuario(fila, modulosAsignados);
    // Nunca incluir modulos_asignados en el JWT: la BD es siempre la fuente de verdad.
    const token = jwt.sign(
      { id: Number(fila.id), nick: usuario.nick, email: usuario.email, rol: usuario.rol },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      mensaje: 'Login correcto',
      token,
      usuario,
    });
  } catch (err) {
    console.error('Error en login:', err);
    return res.status(500).json({
      mensaje: 'Error interno al iniciar sesión',
      error: 'Error interno al iniciar sesión',
    });
  }
}

export async function yo(req, res) {
  try {
    const resultado = await query(
      `SELECT id, nick, email, rol, avatar_url, ciclo_actual_id,
              puntos_totales, racha_actual, mejor_racha, logros, created_at
       FROM usuarios
       WHERE id = $1`,
      [req.usuario.id]
    );

    if (resultado.rowCount === 0) {
      return res.status(401).json({
        mensaje: 'La sesión ha caducado.',
        error: 'La sesión ha caducado.',
      });
    }

    const fila = resultado.rows[0];
    const modulosAsignados = await obtenerModulosAsignadosUsuario(fila.id, fila.rol);
    return res.json(formatearUsuario(fila, modulosAsignados));
  } catch (err) {
    console.error('Error en yo:', err);
    return res.status(500).json({
      mensaje: 'Error al verificar la sesión',
      error: 'Error al verificar la sesión',
    });
  }
}

export async function solicitarRecuperacion(req, res) {
  if (!correoConfigurado()) {
    return res.status(503).json({
      mensaje: 'La recuperación de contraseña por correo no está activada en este momento.',
      error: 'Servicio de correo no configurado.',
    });
  }

  try {
    const { email } = req.body;
    const emailNorm = email.trim().toLowerCase();
    const mensajeGenerico =
      'Si existe una cuenta con ese correo, recibirás un enlace para restablecer tu contraseña.';

    const resultado = await query(
      'SELECT id, email FROM usuarios WHERE LOWER(email) = $1',
      [emailNorm]
    );

    if (resultado.rowCount === 0) {
      return res.json({ enviado: true, mensaje: mensajeGenerico });
    }

    const usuario = resultado.rows[0];
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashTokenRecuperacion(token);

    // Limpiar tokens previos del usuario y guardar el nuevo en PostgreSQL (caduca en 30 min)
    await query('DELETE FROM tokens_recuperacion WHERE usuario_id = $1 OR expira_en < NOW()', [
      usuario.id,
    ]);
    await query(
      `INSERT INTO tokens_recuperacion (usuario_id, token_hash, expira_en)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
      [usuario.id, tokenHash]
    );

    const enlace = `${obtenerUrlFrontend()}/restablecer?token=${token}`;
    try {
      await enviarCorreoRecuperacion({ para: usuario.email, enlace });
    } catch (errCorreo) {
      await query('DELETE FROM tokens_recuperacion WHERE token_hash = $1', [tokenHash]);
      throw errCorreo;
    }

    return res.json({ enviado: true, mensaje: mensajeGenerico });
  } catch (err) {
    console.error('Error en solicitarRecuperacion:', err);
    return res.status(500).json({
      mensaje: 'Error al solicitar la recuperación de contraseña',
      error: 'Error al solicitar la recuperación de contraseña',
    });
  }
}

export async function restablecerPassword(req, res) {
  try {
    const { token, password } = req.body;
    const tokenHash = hashTokenRecuperacion(token);

    const resToken = await query(
      `SELECT id, usuario_id
       FROM tokens_recuperacion
       WHERE token_hash = $1
         AND usado = FALSE
         AND expira_en > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (resToken.rowCount === 0) {
      return res.status(400).json({
        mensaje: 'El enlace no es válido o ha caducado. Solicita uno nuevo.',
        error: 'El enlace no es válido o ha caducado. Solicita uno nuevo.',
      });
    }

    const { id: tokenId, usuario_id: usuarioId } = resToken.rows[0];
    const password_hash = await bcrypt.hash(password, 10);

    await query('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [
      password_hash,
      usuarioId,
    ]);
    await query(
      'UPDATE tokens_recuperacion SET usado = TRUE WHERE id = $1 OR usuario_id = $2',
      [tokenId, usuarioId]
    );

    return res.json({ ok: true });
  } catch (err) {
    console.error('Error en restablecerPassword:', err);
    return res.status(500).json({
      mensaje: 'Error al restablecer la contraseña',
      error: 'Error al restablecer la contraseña',
    });
  }
}

// DELETE /auth/me (y DELETE /auth/yo) -> Elimina la cuenta del usuario autenticado y todos sus datos.
export async function eliminarMiCuenta(req, res) {
  try {
    const usuarioId = req.usuario.id;

    const resUser = await query('SELECT id, rol FROM usuarios WHERE id = $1', [usuarioId]);
    if (resUser.rowCount === 0) {
      return res.status(404).json({
        mensaje: 'La cuenta no existe.',
        error: 'Usuario no encontrado.',
      });
    }

    if (resUser.rows[0].rol === 'admin') {
      const resAdmins = await query("SELECT COUNT(*)::int AS total FROM usuarios WHERE rol = 'admin'");
      if ((resAdmins.rows[0]?.total ?? 0) <= 1) {
        return res.status(409).json({
          mensaje: 'No puedes eliminar tu cuenta porque eres el único administrador.',
          error: 'No se puede eliminar el último administrador.',
        });
      }
    }

    await query('DELETE FROM usuarios WHERE id = $1', [usuarioId]);
    return res.json({
      ok: true,
      mensaje: 'Tu cuenta y todos tus datos asociados han sido eliminados.',
    });
  } catch (err) {
    console.error('Error en eliminarMiCuenta:', err);
    return res.status(500).json({
      mensaje: 'Error interno al eliminar la cuenta.',
      error: 'Error interno al eliminar la cuenta.',
    });
  }
}
