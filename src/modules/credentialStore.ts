import { config } from "../../package.json";
import type { OAuthTokens } from "./types";

const ORIGIN = `chrome://${config.addonRef}`;
const REALM = config.addonID;
const APP_SECRET_USER = "app-secret";
const TOKENS_USER = "oauth-tokens";

export class CredentialStore {
  private get loginManager(): any {
    return (ztoolkit.getGlobal("Services") as any).logins;
  }

  async ready(): Promise<void> {
    const init = this.loginManager?.initializationPromise;
    if (init && typeof init.then === "function") {
      try {
        await init;
      } catch {
        // Defer login errors to the actual credential access.
      }
    }
  }

  private find(username: string): any | undefined {
    try {
      return this.loginManager
        .findLogins(ORIGIN, null, REALM)
        .find((login: any) => login.username === username);
    } catch (error) {
      if (isLoginDataNotReady(error)) return undefined;
      throw error;
    }
  }

  private async set(username: string, password: string): Promise<void> {
    await this.ready();
    const current = this.find(username);
    if (current) {
      const replacement = this.createLogin(username, password);
      this.loginManager.modifyLogin(current, replacement);
      return;
    }

    const login = this.createLogin(username, password);
    if (typeof this.loginManager.addLoginAsync === "function") {
      await this.loginManager.addLoginAsync(login);
      return;
    }
    this.loginManager.addLogin(login);
  }

  private createLogin(username: string, password: string): any {
    const components = ztoolkit.getGlobal("Components") as any;
    const LoginInfo = components.Constructor(
      "@mozilla.org/login-manager/loginInfo;1",
      "nsILoginInfo",
      "init",
    );
    return new LoginInfo(ORIGIN, null, REALM, username, password, "", "");
  }

  getAppSecret(): string | undefined {
    return this.find(APP_SECRET_USER)?.password || undefined;
  }

  async setAppSecret(secret: string): Promise<void> {
    await this.set(APP_SECRET_USER, secret);
  }

  clearAppSecret(): void {
    const login = this.find(APP_SECRET_USER);
    if (login) this.loginManager.removeLogin(login);
  }

  getTokens(): OAuthTokens | undefined {
    const raw = this.find(TOKENS_USER)?.password;
    if (!raw) return undefined;
    try {
      const value = JSON.parse(raw) as unknown;
      return isOAuthTokens(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  async setTokens(tokens: OAuthTokens): Promise<void> {
    await this.set(TOKENS_USER, JSON.stringify(tokens));
  }

  clearTokens(): void {
    const login = this.find(TOKENS_USER);
    if (login) this.loginManager.removeLogin(login);
  }
}

function isLoginDataNotReady(error: unknown): boolean {
  const text =
    error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return text.includes("Data is not ready");
}

function isOAuthTokens(value: unknown): value is OAuthTokens {
  if (!value || typeof value !== "object") return false;
  const tokens = value as Record<string, unknown>;
  return (
    typeof tokens.accessToken === "string" &&
    Boolean(tokens.accessToken) &&
    typeof tokens.refreshToken === "string" &&
    Boolean(tokens.refreshToken) &&
    typeof tokens.expiresAt === "number" &&
    Number.isFinite(tokens.expiresAt) &&
    typeof tokens.refreshExpiresAt === "number" &&
    Number.isFinite(tokens.refreshExpiresAt) &&
    typeof tokens.scope === "string"
  );
}
