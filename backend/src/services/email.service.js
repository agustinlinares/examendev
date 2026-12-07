// Servicio de envío de correos para recuperación de contraseña (Resend API)
// Si no hay RESEND_API_KEY y MAIL_FROM configurados, la recuperación queda desactivada.

export function correoConfigurado() {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.MAIL_FROM?.trim());
}

export function obtenerUrlFrontend() {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
}

export async function enviarCorreoRecuperacion({ para, enlace }) {
  if (!correoConfigurado()) {
    throw new Error('Servicio de correo no configurado (faltan RESEND_API_KEY y MAIL_FROM).');
  }

  const respuesta = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.MAIL_FROM.trim(),
      to: [para],
      subject: 'Restablece tu contraseña en ExamenDev',
      html: `
        <p>Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en ExamenDev.</p>
        <p><a href="${enlace}">Haz clic aquí para elegir una nueva contraseña</a></p>
        <p>Este enlace caduca en 30 minutos. Si no has solicitado este cambio, puedes ignorar este correo.</p>
      `,
      text: `Hemos recibido una solicitud para restablecer tu contraseña en ExamenDev.\n\nAbre este enlace (caduca en 30 minutos):\n${enlace}\n\nSi no has solicitado este cambio, puedes ignorar este correo.`,
    }),
  });

  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => '');
    throw new Error(`Error al enviar correo con Resend (${respuesta.status}): ${detalle}`);
  }
}
