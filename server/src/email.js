const { BREVO_API_KEY, BREVO_SENDER_EMAIL, APP_URL } = require('./config');

function buildVerificationEmailHtml({ fullName, verifyUrl }) {
  const safeName = String(fullName || 'User').replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Verify your TeleDrive Cloud account</title>
</head>
<body style="margin:0;padding:0;background-color:#060b19;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#060b19;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background-color:#0d152a;border:1px solid rgba(59,130,246,0.22);border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:linear-gradient(135deg,#0f172a,#1e3a8a);padding:28px 24px;text-align:center;">
              <div style="display:inline-block;width:48px;height:48px;line-height:48px;border-radius:14px;background:#2563eb;color:#ffffff;font-size:22px;font-weight:bold;margin-bottom:10px;">✈</div>
              <div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-0.02em;">TeleDrive Cloud</div>
              <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;color:#93c5fd;text-transform:uppercase;margin-top:4px;">UNLIMITED CLOUD STORAGE • FAST STREAMING</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px;">
              <h1 style="margin:0 0 12px 0;font-size:20px;font-weight:700;color:#ffffff;">Welcome to TeleDrive, ${safeName}! 🎉</h1>
              <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#cbd5e1;">
                Thank you for creating an account with TeleDrive. To activate your account and start uploading unlimited files and folders, please verify your email address by clicking the button below.
              </p>

              <div style="background-color:rgba(30,58,138,0.28);border:1px solid rgba(59,130,246,0.35);border-radius:10px;padding:12px 16px;text-align:center;margin-bottom:22px;font-size:13px;color:#93c5fd;">
                ⏱ This verification link is valid for <strong>24 hours</strong>
              </div>

              <div style="text-align:center;margin-bottom:24px;">
                <a href="${verifyUrl}" style="display:inline-block;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:14px 28px;border-radius:10px;">
                  Verify Email &amp; Activate Storage
                </a>
              </div>

              <div style="background-color:#080f20;border:1px solid rgba(148,163,184,0.16);border-radius:10px;padding:14px;margin-bottom:20px;">
                <div style="font-size:12px;font-weight:600;color:#94a3b8;margin-bottom:6px;">Button not working? Copy and paste this link into your browser:</div>
                <div style="font-size:12px;line-height:1.5;word-break:break-all;color:#38bdf8;">
                  <a href="${verifyUrl}" style="color:#38bdf8;text-decoration:underline;">${verifyUrl}</a>
                </div>
              </div>

              <div style="background-color:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.22);border-radius:10px;padding:12px 14px;font-size:12px;line-height:1.5;color:#cbd5e1;">
                🛡 <strong>Security Warning:</strong> If you did not create a TeleDrive account, you can safely ignore this email.
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px;text-align:center;border-top:1px solid rgba(148,163,184,0.12);font-size:11px;color:#64748b;">
              © ${new Date().getFullYear()} TeleDrive Cloud • Powered by Telegram MTProto Architecture
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendVerificationEmail({ toEmail, fullName, token, origin }) {
  const baseUrl = (origin || APP_URL).replace(/\/+$/, '');
  const verifyUrl = `${baseUrl}/?verify_email=${encodeURIComponent(token)}`;

  console.log(`[Auth] Verification link for ${toEmail}: ${verifyUrl}`);

  if (!BREVO_API_KEY || !BREVO_SENDER_EMAIL) {
    return { sent: false, reason: 'Brevo credentials not configured', verifyUrl };
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': BREVO_API_KEY,
      },
      body: JSON.stringify({
        sender: {
          name: 'TeleDrive Cloud',
          email: BREVO_SENDER_EMAIL,
        },
        to: [{ email: toEmail, name: fullName || toEmail }],
        subject: '[TeleDrive] Verify your email address to activate your account',
        htmlContent: buildVerificationEmailHtml({ fullName, verifyUrl }),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[Brevo] Email send failed (${res.status}): ${errText}`);
      return { sent: false, reason: `Brevo HTTP ${res.status}`, verifyUrl };
    }

    const data = await res.json();
    return { sent: true, messageId: data.messageId, verifyUrl };
  } catch (err) {
    console.error('[Brevo] Network error:', err.message);
    return { sent: false, reason: err.message, verifyUrl };
  }
}

function buildPasswordResetEmailHtml({ fullName, resetUrl }) {
  const safeName = String(fullName || 'User').replace(/[<>&"]/g, '');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Reset your TeleDrive Cloud password</title>
</head>
<body style="margin:0;padding:0;background-color:#060b19;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#060b19;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background-color:#0d152a;border:1px solid rgba(59,130,246,0.22);border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background:linear-gradient(135deg,#0f172a,#1e3a8a);padding:28px 24px;text-align:center;">
              <div style="display:inline-block;width:48px;height:48px;line-height:48px;border-radius:14px;background:#2563eb;color:#ffffff;font-size:22px;font-weight:bold;margin-bottom:10px;">✈</div>
              <div style="font-size:22px;font-weight:800;color:#ffffff;letter-spacing:-0.02em;">TeleDrive Cloud</div>
              <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;color:#93c5fd;text-transform:uppercase;margin-top:4px;">PASSWORD RESET REQUEST</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px;">
              <h1 style="margin:0 0 12px 0;font-size:20px;font-weight:700;color:#ffffff;">Reset Your Password, ${safeName}</h1>
              <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#cbd5e1;">
                We received a request to reset your TeleDrive Cloud password. Click the button below to choose a new password.
              </p>

              <div style="background-color:rgba(30,58,138,0.28);border:1px solid rgba(59,130,246,0.35);border-radius:10px;padding:12px 16px;text-align:center;margin-bottom:22px;font-size:13px;color:#93c5fd;">
                ⏱ This password reset link expires in <strong>30 minutes</strong>
              </div>

              <div style="text-align:center;margin-bottom:24px;">
                <a href="${resetUrl}" style="display:inline-block;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:14px 28px;border-radius:10px;">
                  Reset Password
                </a>
              </div>

              <div style="background-color:#080f20;border:1px solid rgba(148,163,184,0.16);border-radius:10px;padding:14px;margin-bottom:20px;">
                <div style="font-size:12px;font-weight:600;color:#94a3b8;margin-bottom:6px;">Button not working? Copy and paste this link into your browser:</div>
                <div style="font-size:12px;line-height:1.5;word-break:break-all;color:#38bdf8;">
                  <a href="${resetUrl}" style="color:#38bdf8;text-decoration:underline;">${resetUrl}</a>
                </div>
              </div>

              <div style="background-color:rgba(245,158,11,0.08);border:1px solid rgba(245,158,11,0.22);border-radius:10px;padding:12px 14px;font-size:12px;line-height:1.5;color:#cbd5e1;">
                🛡 <strong>Security Warning:</strong> If you did not request a password reset, please ignore this email — your password will remain unchanged.
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px;text-align:center;border-top:1px solid rgba(148,163,184,0.12);font-size:11px;color:#64748b;">
              © ${new Date().getFullYear()} TeleDrive Cloud • Powered by Telegram MTProto Architecture
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

async function sendPasswordResetEmail({ toEmail, fullName, token, origin }) {
  const baseUrl = (origin || APP_URL).replace(/\/+$/, '');
  const resetUrl = `${baseUrl}/auth?mode=reset&token=${encodeURIComponent(token)}`;

  if (!BREVO_API_KEY || !BREVO_SENDER_EMAIL) {
    console.warn(`[Auth] Password reset requested for ${toEmail} (Brevo not configured)`);
    return { sent: false, reason: 'Brevo credentials not configured' };
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': BREVO_API_KEY,
      },
      body: JSON.stringify({
        sender: {
          name: 'TeleDrive Cloud',
          email: BREVO_SENDER_EMAIL,
        },
        to: [{ email: toEmail, name: fullName || toEmail }],
        subject: '[TeleDrive] Reset your password',
        htmlContent: buildPasswordResetEmailHtml({ fullName, resetUrl }),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.error(`[Brevo] Password reset send failed (${res.status}): ${errText}`);
      return { sent: false, reason: `Brevo HTTP ${res.status}` };
    }

    const data = await res.json();
    return { sent: true, messageId: data.messageId };
  } catch (err) {
    console.error('[Brevo] Network error:', err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = { sendVerificationEmail, sendPasswordResetEmail };
