import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  register,
  login,
  yo,
  eliminarMiCuenta,
  solicitarRecuperacion,
  restablecerPassword,
} from '../controllers/auth.controller.js';
import { verificarToken } from '../middlewares/auth.middleware.js';
import { validarBody } from '../middlewares/validate.middleware.js';
import {
  registerSchema,
  loginSchema,
  recuperarSchema,
  restablecerSchema,
} from '../schemas/auth.schema.js';

const router = Router();

// Límites contra fuerza bruta, por IP. Se separan para no bloquear a una clase entera
// que comparte la misma IP: en el login solo cuentan los intentos fallidos.
const crearLimitador = (windowMs, limit, extra = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      mensaje: 'Demasiados intentos. Espera unos minutos antes de volver a intentarlo.',
      error: 'Demasiados intentos en autenticación.',
    },
    ...extra,
  });

const loginLimiter = crearLimitador(15 * 60 * 1000, 10, { skipSuccessfulRequests: true }); // 10 fallos / 15 min
const registroLimiter = crearLimitador(60 * 60 * 1000, 30); // 30 cuentas nuevas / hora
const recuperacionLimiter = crearLimitador(15 * 60 * 1000, 5); // 5 solicitudes / 15 min

// POST /auth/registro y POST /auth/register
router.post('/registro', registroLimiter, validarBody(registerSchema), register);
router.post('/register', registroLimiter, validarBody(registerSchema), register);

// POST /auth/login
router.post('/login', loginLimiter, validarBody(loginSchema), login);

// GET /auth/yo y GET /auth/me
router.get('/yo', verificarToken, yo);
router.get('/me', verificarToken, yo);

// DELETE /auth/yo y DELETE /auth/me -> Elimina la cuenta del propio usuario
router.delete('/yo', verificarToken, eliminarMiCuenta);
router.delete('/me', verificarToken, eliminarMiCuenta);

// POST /auth/recuperar y POST /auth/restablecer
router.post('/recuperar', recuperacionLimiter, validarBody(recuperarSchema), solicitarRecuperacion);
router.post('/restablecer', recuperacionLimiter, validarBody(restablecerSchema), restablecerPassword);

export default router;
