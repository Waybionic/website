import { NextResponse } from "next/server";
import nodemailer from "nodemailer";
import {
  isAllowedOrigin,
  readLimitedBody,
  RETRY_AFTER_SECONDS,
  takeSubmissionSlot
} from "./guard";

export const runtime = "nodejs";

type ContactPayload = Partial<
  Record<"firstName" | "lastName" | "fullName" | "email" | "message" | "website", unknown>
>;

const maxLengths = {
  firstName: 100,
  lastName: 100,
  fullName: 201, // first name, space, last name
  email: 254,
  message: 5000
};

// Commas, semicolons and angle brackets would let one value hold several addresses.
const emailPattern = /^[^@\s<>,;]+@[^@\s<>,;]+\.[^@\s<>,;]+$/;

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalize(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** For values used in mail headers: also removes control characters, including line breaks. */
function normalizeHeader(value: unknown) {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").trim() : "";
}

export async function POST(request: Request) {
  if (!isAllowedOrigin(request.headers.get("origin"))) {
    return NextResponse.json(
      { error: "This request is not allowed." },
      { status: 403 }
    );
  }

  let payload: ContactPayload;

  try {
    const body = await readLimitedBody(request);
    if (body === null) {
      return NextResponse.json(
        { error: "Your message is too long." },
        { status: 413 }
      );
    }
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new TypeError("Expected a JSON object.");
    }
    payload = parsed;
  } catch {
    return NextResponse.json(
      { error: "Invalid request payload." },
      { status: 400 }
    );
  }

  // Honeypot: people never see this field. Report success so bots do not adapt.
  if (normalize(payload.website)) {
    return NextResponse.json({ ok: true });
  }

  const firstName = normalizeHeader(payload.firstName);
  const lastName = normalizeHeader(payload.lastName);
  const fullName = normalizeHeader(payload.fullName) || `${firstName} ${lastName}`.trim();
  const email = normalizeHeader(payload.email);
  const message = normalize(payload.message);

  if (!firstName || !lastName || !email) {
    return NextResponse.json(
      { error: "Please complete all required fields." },
      { status: 400 }
    );
  }

  if (
    firstName.length > maxLengths.firstName ||
    lastName.length > maxLengths.lastName ||
    fullName.length > maxLengths.fullName
  ) {
    return NextResponse.json(
      { error: "Please enter a shorter name." },
      { status: 400 }
    );
  }

  if (message.length > maxLengths.message) {
    return NextResponse.json(
      { error: `Please keep your message under ${maxLengths.message} characters.` },
      { status: 400 }
    );
  }

  if (email.length > maxLengths.email || !emailPattern.test(email)) {
    return NextResponse.json(
      { error: "Please enter a valid email address." },
      { status: 400 }
    );
  }

  if (!takeSubmissionSlot(request)) {
    return NextResponse.json(
      { error: "Too many messages. Please try again in a few minutes." },
      { status: 429, headers: { "Retry-After": String(RETRY_AFTER_SECONDS) } }
    );
  }

  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || "");
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const smtpSecure = process.env.SMTP_SECURE === "true" || smtpPort === 465;

  if (!smtpHost || !smtpPort || !smtpUser || !smtpPass) {
    console.error("Contact email missing SMTP config.", {
      hasHost: Boolean(smtpHost),
      hasPort: Number.isFinite(smtpPort) && smtpPort > 0,
      hasUser: Boolean(smtpUser),
      hasPass: Boolean(smtpPass)
    });
    return NextResponse.json(
      { error: "Email service is not configured yet." },
      { status: 500 }
    );
  }

  const toAddress = process.env.CONTACT_TO || "waybionics@gmail.com";
  const fromAddress = process.env.CONTACT_FROM || `Waybionic Website <${smtpUser}>`;

  const submittedAt = new Date().toISOString();
  const safeName = escapeHtml(fullName || "Website Visitor");
  const safeEmail = escapeHtml(email);
  const safeMessage = escapeHtml(message);

  const textBody = [
    "New Contact Request",
    "",
    `Name: ${fullName || "Website Visitor"}`,
    `Email: ${email}`,
    `Submitted: ${submittedAt}`,
    "",
    "Message:",
    message
  ].join("\n");

  const htmlBody = `
    <div style="font-family: Arial, Helvetica, sans-serif; color: #111827; line-height: 1.6;">
      <h2 style="margin: 0 0 12px;">New Contact Request</h2>
      <table style="border-collapse: collapse; width: 100%; margin-bottom: 16px;">
        <tbody>
          <tr>
            <td style="padding: 6px 0; font-weight: 600; width: 110px;">Name</td>
            <td style="padding: 6px 0;">${safeName}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">Email</td>
            <td style="padding: 6px 0;"><a href="mailto:${safeEmail}" style="color: #2563eb;">${safeEmail}</a></td>
          </tr>
          <tr>
            <td style="padding: 6px 0; font-weight: 600;">Submitted</td>
            <td style="padding: 6px 0;">${submittedAt}</td>
          </tr>
        </tbody>
      </table>
      <div style="font-weight: 600; margin-bottom: 6px;">Message</div>
      <div style="white-space: pre-wrap; border: 1px solid #e5e7eb; padding: 12px; border-radius: 6px; background: #f9fafb;">
        ${safeMessage}
      </div>
      <p style="margin-top: 16px; font-size: 12px; color: #6b7280;">
        Submitted from the WayBionic website contact form.
      </p>
    </div>
  `;

  try {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: {
        user: smtpUser,
        pass: smtpPass
      }
    });

    await transporter.sendMail({
      to: toAddress,
      from: fromAddress,
      replyTo: email,
      subject: `WayBionic Contact from ${fullName || email}`,
      text: textBody,
      html: htmlBody
    });
  } catch (error) {
    const err = error as Error & {
      code?: string;
      responseCode?: number;
      response?: string;
      command?: string;
    };
    console.error("Contact email send failed.", {
      message: err.message,
      code: err.code,
      responseCode: err.responseCode,
      response: err.response,
      command: err.command
    });
    return NextResponse.json(
      { error: "Unable to send your message right now." },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true });
}
