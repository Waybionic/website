import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import net from "node:net";
import { after, before, beforeEach, mock, test } from "node:test";

// Node needs explicit extensions where the Next.js bundler does not.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier === "./guard") return nextResolve("./guard.ts", context);
    return nextResolve(specifier, context);
  },
});

const WINDOW_MS = 10 * 60 * 1000;
const ORIGIN = "https://www.waybionic.com";
const valid = {
  firstName: "Ada",
  lastName: "Lovelace",
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  message: "Hello team",
};

let POST;
let smtp;
let connections = 0;
let messages = [];

/** Minimal SMTP server, so the tests see what is really sent and how often SMTP is opened. */
function startSmtp() {
  const server = net.createServer((socket) => {
    connections += 1;
    let buffer = "";
    let inData = false;
    socket.on("error", () => {});
    socket.write("220 test ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      for (;;) {
        const terminator = inData ? "\r\n.\r\n" : "\r\n";
        const end = buffer.indexOf(terminator);
        if (end === -1) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + terminator.length);
        if (inData) {
          inData = false;
          messages.push(part);
          socket.write("250 queued\r\n");
        } else if (/^EHLO/i.test(part)) {
          socket.write("250-test\r\n250 AUTH PLAIN\r\n");
        } else if (/^AUTH/i.test(part)) {
          socket.write("235 ok\r\n");
        } else if (/^DATA/i.test(part)) {
          inData = true;
          socket.write("354 go\r\n");
        } else if (/^QUIT/i.test(part)) {
          socket.end("221 bye\r\n");
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function post(body, { origin = ORIGIN, ip = "192.0.2.1", headers = {}, raw = false } = {}) {
  return POST(new Request("http://127.0.0.1:3000/api/contact", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(origin && { Origin: origin }),
      ...(ip && { "CF-Connecting-IP": ip }),
      ...headers,
    },
    body: raw ? body : JSON.stringify(body),
    duplex: "half",
  }));
}

function header(message, name) {
  return message.split("\r\n\r\n")[0].match(new RegExp(`^${name}: (.*)$`, "mi"))?.[1];
}

before(async () => {
  smtp = await startSmtp();
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.address().port),
    SMTP_USER: "site@example.com",
    SMTP_PASS: "test-only",
    SMTP_SECURE: "false",
    CONTACT_TO: "team@example.com",
    NODE_ENV: "production",
  });
  delete process.env.CONTACT_FROM;
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  ({ POST } = await import("./route.ts"));
});

beforeEach(() => {
  // Each test starts with an empty rate-limit window.
  mock.timers.tick(WINDOW_MS + 1);
  connections = 0;
  messages = [];
  process.env.NODE_ENV = "production";
});

after(() => {
  mock.timers.reset();
  smtp.close();
});

test("delivers a normal submission", async () => {
  const response = await post(valid);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(messages.length, 1);
  assert.equal(header(messages[0], "Subject"), "WayBionic Contact from Ada Lovelace");
  assert.equal(header(messages[0], "Reply-To"), "ada@example.com");
  assert.match(messages[0], /Hello team/);
});

test("rejects JSON that is not an object with 400", async () => {
  for (const body of ["null", "[]", "5", '"text"', "true", "{", ""]) {
    const response = await post(body, { raw: true });
    assert.equal(response.status, 400, body);
  }
  assert.equal(connections, 0);
});

test("caps the body at 16 KB, with or without a Content-Length", async () => {
  const large = JSON.stringify({ ...valid, padding: "x".repeat(16 * 1024) });
  const declared = await post(large, { raw: true, headers: { "Content-Length": String(large.length) } });
  assert.equal(declared.status, 413);

  const stream = new Blob([large]).stream();
  assert.equal((await post(stream, { raw: true })).status, 413);

  // Multi-byte text is measured in bytes, not characters.
  const wide = JSON.stringify({ ...valid, padding: "\u754c".repeat(6000) });
  assert.equal((await post(wide, { raw: true })).status, 413);
  assert.equal(connections, 0);
});

test("limits each field's length", async () => {
  const tooLong = {
    firstName: "x".repeat(101),
    lastName: "x".repeat(101),
    fullName: "x".repeat(202),
    email: `${"x".repeat(250)}@example.com`,
    message: "x".repeat(5001),
  };
  for (const [field, value] of Object.entries(tooLong)) {
    assert.equal((await post({ ...valid, [field]: value })).status, 400, field);
  }
  assert.equal(connections, 0);

  const longest = { firstName: "x".repeat(100), lastName: "y".repeat(100), message: "z".repeat(5000) };
  const response = await post({ ...valid, ...longest, fullName: `${longest.firstName} ${longest.lastName}` });
  assert.equal(response.status, 200);
});

test("strips control characters from the name and email", async () => {
  const response = await post({
    ...valid,
    fullName: "Ada\r\nBcc: other@example.com\u0000\u001b",
    email: "ada\r\n@example.com\u0000",
  });
  assert.equal(response.status, 200);
  assert.equal(header(messages[0], "Subject"), "WayBionic Contact from AdaBcc: other@example.com");
  assert.equal(header(messages[0], "Reply-To"), "ada@example.com");
  assert.doesNotMatch(messages[0], /^Bcc:/m);

  // The fallback name is built from the first and last name.
  await post({ ...valid, fullName: undefined, firstName: "Ada\r\nX: 1", lastName: "L\n" });
  assert.equal(header(messages[1], "Subject"), "WayBionic Contact from AdaX: 1 L");
});

test("accepts exactly one reply address", async () => {
  for (const email of ["a,b@example.com", "a;b@example.com", "x<b@example.com>"]) {
    assert.equal((await post({ ...valid, email })).status, 400, email);
  }
  assert.equal(connections, 0);
});

test("accepts only the site's own origins", async () => {
  for (const origin of [
    null,
    "null",
    "https://example.com",
    "http://www.waybionic.com",
    "https://www.waybionic.com.example.com",
    "http://localhost:3000",
  ]) {
    assert.equal((await post(valid, { origin })).status, 403, String(origin));
  }
  assert.equal(connections, 0);
  assert.equal((await post(valid, { origin: "https://waybionic.com" })).status, 200);
});

test("accepts localhost origins outside production only", async () => {
  process.env.NODE_ENV = "development";
  assert.equal((await post(valid, { origin: "http://localhost:3000" })).status, 200);
  assert.equal((await post(valid, { origin: "http://127.0.0.1:3001" })).status, 200);
  assert.equal((await post(valid, { origin: "http://localhost.example.com" })).status, 403);
});

test("drops honeypot submissions without sending mail", async () => {
  const response = await post({ ...valid, website: "https://example.com" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(connections, 0);
  assert.equal((await post({ ...valid, website: "" })).status, 200);
  assert.equal(connections, 1);
});

test("allows five submissions per IPv4 address per window", async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await post(valid)).status, 200);
  const limited = await post(valid);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "600");
  assert.equal((await post(valid, { ip: "::ffff:192.0.2.1" })).status, 429);
  assert.equal(connections, 5, "a limited request must not open SMTP");
  assert.equal((await post(valid, { ip: "192.0.2.2" })).status, 200);

  mock.timers.tick(WINDOW_MS + 1);
  assert.equal((await post(valid)).status, 200);
});

test("counts an IPv6 /64 as one network", async () => {
  const sameNetwork = [
    "2001:db8:1:2::1",
    "2001:db8:1:2::2",
    "2001:0db8:0001:0002:ffff:ffff:ffff:ffff",
    "2001:DB8:1:2:a:b:c:d",
    "2001:db8:1:2:1::",
  ];
  for (const ip of sameNetwork) assert.equal((await post(valid, { ip })).status, 200, ip);
  assert.equal((await post(valid, { ip: "2001:db8:1:2:9::9" })).status, 429);
  assert.equal(connections, 5);
  assert.equal((await post(valid, { ip: "2001:db8:1:3::1" })).status, 200);
});

test("requests without a usable client address share one limit", async () => {
  for (const ip of [null, "junk", null, "junk", null]) assert.equal((await post(valid, { ip })).status, 200);
  assert.equal((await post(valid, { ip: "other junk" })).status, 429);
});

test("invalid submissions do not use up the limit", async () => {
  for (let i = 0; i < 10; i += 1) assert.equal((await post({ ...valid, email: "nope" })).status, 400);
  assert.equal((await post(valid)).status, 200);
});

test("a global limit covers many networks", async () => {
  for (let i = 0; i < 50; i += 1) {
    assert.equal((await post(valid, { ip: `198.51.100.${i}` })).status, 200);
  }
  assert.equal((await post(valid, { ip: "203.0.113.1" })).status, 429);
  assert.equal(connections, 50);
});
