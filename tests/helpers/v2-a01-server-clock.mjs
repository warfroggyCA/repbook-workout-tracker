import { subscribe } from "node:diagnostics_channel";
import { mock } from "node:test";

// The A01 export covers the synthetic workouts and notes from August 1–5.
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 7, 6, 16) });

// Node generates its default HTTP Date from the host clock. Send the fixture
// date so browsers interpret the server's session-cookie expiry consistently.
subscribe("http.server.request.start", ({ response }) => {
  response.setHeader("Date", new Date().toUTCString());
  // WebKit evaluates Expires against its own clock even with a server Date.
  // Express the same remaining lifetime using the relative Max-Age attribute.
  const setHeader = response.setHeader;
  response.setHeader = function (name, value) {
    if (name.toLowerCase() === "set-cookie") {
      value = [value].flat().map((cookie) => {
        const expires = /;\s*Expires=([^;]+)/i.exec(cookie);
        if (!expires || /;\s*Max-Age=/i.test(cookie)) return cookie;
        const seconds = Math.floor((Date.parse(expires[1]) - Date.now()) / 1000);
        return Number.isFinite(seconds) ? `${cookie}; Max-Age=${Math.max(0, seconds)}` : cookie;
      });
    }
    return setHeader.call(this, name, value);
  };
});
