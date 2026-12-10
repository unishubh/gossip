const test = require("node:test");
const assert = require("node:assert/strict");

const {
  isAuthEnabled,
  verifyPassword,
  issueAuthToken,
  verifyAuthToken,
  requireAuth
} = require("../src/middleware/auth");
const authRouter = require("../src/routes/auth");

let originalPassword;

function invokeRouter(router, method, path, { headers = {}, body = {} } = {}) {
  return new Promise((resolve) => {
    const req = {
      method: method.toUpperCase(),
      url: path,
      path,
      headers,
      body
    };
    let statusCode = 200;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ statusCode, body: payload });
      }
    };
    router.handle(req, res, () => resolve({ statusCode: 404, body: null }));
  });
}

test.beforeEach(() => {
  originalPassword = process.env.APP_PASSWORD;
});

test.afterEach(() => {
  if (originalPassword === undefined) delete process.env.APP_PASSWORD;
  else process.env.APP_PASSWORD = originalPassword;
});

test("auth middleware allows open access when APP_PASSWORD is unset", async () => {
  delete process.env.APP_PASSWORD;
  assert.equal(isAuthEnabled(), false);

  let nextCalled = false;
  requireAuth({ headers: {} }, {}, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);

  const statusRes = await invokeRouter(authRouter, "GET", "/status");
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.body.authEnabled, false);
  assert.equal(statusRes.body.authenticated, true);
});

test("auth issues HMAC tokens, rejects tampered/expired tokens, and enforces requireAuth", async () => {
  process.env.APP_PASSWORD = "super-secret-passcode";
  assert.equal(isAuthEnabled(), true);
  assert.equal(verifyPassword("wrong"), false);
  assert.equal(verifyPassword("super-secret-passcode"), true);

  // Bad login -> 401
  const badLogin = await invokeRouter(authRouter, "POST", "/login", {
    body: { password: "wrong" }
  });
  assert.equal(badLogin.statusCode, 401);

  // Good login -> 200 + valid token
  const goodLogin = await invokeRouter(authRouter, "POST", "/login", {
    body: { password: "super-secret-passcode" }
  });
  assert.equal(goodLogin.statusCode, 200);
  assert.ok(goodLogin.body.token);

  const token = goodLogin.body.token;
  assert.equal(verifyAuthToken(token), true);
  assert.equal(verifyAuthToken(`${token}tampered`), false);

  // Expired token rejected
  const expired = issueAuthToken(-1000);
  assert.equal(verifyAuthToken(expired.token), false);

  // Middleware enforcement
  let deniedStatus = null;
  requireAuth(
    { headers: {} },
    {
      status(code) {
        deniedStatus = code;
        return { json() {} };
      }
    },
    () => assert.fail("next should not be called")
  );
  assert.equal(deniedStatus, 401);

  let allowed = false;
  requireAuth(
    { headers: { authorization: `Bearer ${token}` } },
    {},
    () => {
      allowed = true;
    }
  );
  assert.equal(allowed, true);

  const statusRes = await invokeRouter(authRouter, "GET", "/status", {
    headers: { authorization: `Bearer ${token}` }
  });
  assert.equal(statusRes.body.authEnabled, true);
  assert.equal(statusRes.body.authenticated, true);
});
