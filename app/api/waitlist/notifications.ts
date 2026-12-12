import { Resend } from "resend";

// Resend can either reject a request or resolve it with an error object.
// Provider messages can contain the address, so only log the operation.
async function deliver(operation: string, request: Promise<{ error: unknown }>) {
  const result = await request.catch(() => null);
  if (!result || result.error) console.error(`[waitlist] ${operation} failed`);
}

export async function notifyWaitlistSignup(email: string) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return;

  const resend = new Resend(apiKey);
  const audienceId = process.env.RESEND_AUDIENCE_ID;
  await Promise.all([
    deliver("Confirmation email", resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL ?? "Studio OS <hello@studio-os.io>",
      to: email,
      subject: "You're on the Studio OS waitlist",
      html: confirmationHtml,
    })),
    audienceId && deliver("Audience signup", resend.contacts.create({
      email,
      audienceId,
      unsubscribed: false,
    })),
  ]);
}

const confirmationHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>You're on the list</title>
</head>
<body style="margin:0;padding:0;background:#F9F9F7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#F9F9F7;padding:48px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border-radius:12px;border:1px solid #E8E8E8;overflow:hidden;">

          <!-- Header -->
          <tr>
            <td style="padding:36px 40px 28px;border-bottom:1px solid #F0F0F0;">
              <table cellpadding="0" cellspacing="0">
                <tr>
                  <td style="width:32px;height:32px;background:#2430AD;border-radius:7px;text-align:center;vertical-align:middle;">
                    <span style="color:#fff;font-size:14px;font-weight:700;line-height:32px;">S</span>
                  </td>
                  <td style="padding-left:10px;">
                    <span style="font-size:15px;font-weight:600;color:#111111;letter-spacing:-0.01em;">studio OS</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:36px 40px 32px;">
              <p style="margin:0 0 8px;font-size:22px;font-weight:600;color:#111111;letter-spacing:-0.02em;line-height:1.25;">
                You&rsquo;re on the list.
              </p>
              <p style="margin:0 0 24px;font-size:15px;color:#666666;line-height:1.6;font-weight:300;">
                Thanks for signing up for early access to Studio OS &mdash; the operating system built for creative studios.
              </p>
              <p style="margin:0 0 24px;font-size:15px;color:#666666;line-height:1.6;font-weight:300;">
                We&rsquo;re building something we wish existed ourselves: one place for references, design tokens, briefs, and projects &mdash; scored, organised, and AI-ready.
              </p>
              <p style="margin:0 0 32px;font-size:15px;color:#666666;line-height:1.6;font-weight:300;">
                We&rsquo;ll reach out personally when your spot is ready.
              </p>

              <!-- CTA button -->
              <table cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background:#111111;border-radius:999px;padding:12px 28px;">
                    <a href="https://studio-os.io" style="color:#ffffff;font-size:14px;font-weight:500;text-decoration:none;letter-spacing:-0.01em;">
                      See what we&rsquo;re building &rarr;
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 40px;border-top:1px solid #F0F0F0;background:#FAFAFA;">
              <p style="margin:0;font-size:12px;color:#999999;line-height:1.5;">
                You&rsquo;re receiving this because you signed up at
                <a href="https://studio-os.io" style="color:#2430AD;text-decoration:none;">studio-os.io</a>.
                <br />If this was a mistake, you can safely ignore this email.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
