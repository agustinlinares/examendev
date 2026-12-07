import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Carga siempre backend/.env aunque ejecutes el comando desde otra carpeta
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const SECRETOS_INSEGUROS = new Set([
  'examendev_clave_secreta_super_segura_2026',
  'cambia_esta_clave_secreta',
  'secret',
  'jwt_secret',
]);

function exigirEnv(nombre) {
  const valor = process.env[nombre]?.trim();
  if (!valor) {
    console.error(`❌ ERROR: Falta la variable de entorno obligatoria ${nombre} en backend/.env`);
    process.exit(1);
  }
  return valor;
}

export const DATABASE_URL = exigirEnv('DATABASE_URL');

try {
  new URL(DATABASE_URL);
} catch {
  console.error('❌ ERROR: DATABASE_URL no tiene un formato de URL PostgreSQL válido.');
  process.exit(1);
}

export const JWT_SECRET = exigirEnv('JWT_SECRET');

if (JWT_SECRET.length < 32 || SECRETOS_INSEGUROS.has(JWT_SECRET)) {
  console.error(
    '❌ ERROR: JWT_SECRET debe ser una clave propia de al menos 32 caracteres (no uses valores de ejemplo). ' +
      'Genera una con: node -e "console.log(require(\'node:crypto\').randomBytes(48).toString(\'hex\'))"'
  );
  process.exit(1);
}
