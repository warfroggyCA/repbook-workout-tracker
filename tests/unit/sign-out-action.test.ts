import { beforeEach, describe, expect, it, vi } from "vitest";
import { signOutCurrentUser } from "@/app/actions/settings";

const { auth, signOut } = vi.hoisted(() => ({ auth: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth, signOut }));

describe("sign-out confirmation", () => {
  beforeEach(() => {
    auth.mockReset();
    signOut.mockReset();
  });

  it("rechecks the server sign-in for each retry and suppresses auth details", async () => {
    auth.mockResolvedValue({ lastProviderSignInAt: 10 });
    signOut.mockRejectedValueOnce(new Error("Interrupted")).mockResolvedValueOnce({
      cookies: [{ name: "__Secure-authjs.session-token.0", value: "", options: { maxAge: 0 } }], redirect: "ignored",
    });
    await expect(signOutCurrentUser(10)).rejects.toThrow("Interrupted");
    expect(await signOutCurrentUser(10)).toEqual({ status: "signed_out" });
    expect(auth).toHaveBeenCalledTimes(2);
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(signOut).toHaveBeenLastCalledWith({ redirect: false, redirectTo: "/sign-in" });
  });

  it("accepts a lost response without changing cookies when already signed out", async () => {
    auth.mockResolvedValue(null);
    expect(await signOutCurrentUser(10)).toEqual({ status: "no_session" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("does not claim an error response or an incomplete cookie result signed out the session", async () => {
    auth.mockResolvedValue({ lastProviderSignInAt: 10 });
    for (const value of [undefined, null, new Response(null, { status: 500 }), {},
      { cookies: [] },
      { cookies: [{ name: "authjs.session-token", value: "", options: { maxAge: 900 } }] },
      { cookies: [{ name: "authjs.callback-url", value: "", options: { maxAge: 0 } }] },
      { cookies: [{ name: "authjs.session-token.backup", value: "", options: { maxAge: 0 } }] }]) {
      signOut.mockResolvedValueOnce(value);
      expect(await signOutCurrentUser(10)).toEqual({ status: "unconfirmed" });
    }
  });

  it("refuses a delayed request or retry against a new provider sign-in", async () => {
    auth.mockResolvedValue({ lastProviderSignInAt: 11 });
    for (const at of [0, 10, 12, -1, 11.5, NaN, Infinity]) {
      expect(await signOutCurrentUser(at)).toEqual({ status: "changed" });
    }
    expect(signOut).not.toHaveBeenCalled();
  });

  it("preserves the legacy null sign-in without guessing from an incomplete session", async () => {
    auth.mockResolvedValueOnce({}).mockResolvedValue({ lastProviderSignInAt: null });
    signOut.mockResolvedValue({ cookies: [{ name: "authjs.session-token", value: "", options: { maxAge: 0 } }] });
    expect(await signOutCurrentUser(0)).toEqual({ status: "changed" });
    expect(await signOutCurrentUser(10)).toEqual({ status: "changed" });
    expect(await signOutCurrentUser(0)).toEqual({ status: "signed_out" });
    expect(signOut).toHaveBeenCalledOnce();
  });
});
