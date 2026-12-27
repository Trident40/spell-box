import { withRetry, type DB } from './db.js';

/**
 * Role-based permissions keyed on the Spell-Box id (SB-XXXXXX). Roles map to permission
 * patterns in config ("school.*", "*"). Grants live in the database; config `owners` always win.
 */
export class Permissions {
  private readonly grants = new Map<string, Set<string>>();
  /** Spell-Box id -> the ArcaneMP account they joined with, so `owners` can list either. */
  private readonly aliases = new Map<string, string>();

  constructor(
    private readonly db: DB,
    private readonly roles: Record<string, string[]>,
    private readonly owners: string[],
  ) {}

  async load(accountId: string): Promise<void> {
    const rows = await this.db.selectFrom('sb_account_roles').select('role').where('account_id', '=', accountId).execute();
    this.grants.set(accountId, new Set(rows.map((r) => r.role)));
  }

  forget(accountId: string): void { this.grants.delete(accountId); this.aliases.delete(accountId); }

  alias(spellboxId: string, arcaneId: string): void { this.aliases.set(spellboxId, arcaneId); }

  rolesOf(accountId: string): string[] {
    const set = new Set(this.grants.get(accountId) ?? []);
    const alias = this.aliases.get(accountId);
    if (this.owners.includes(accountId) || (alias && this.owners.includes(alias))) set.add('owner');
    return [...set];
  }

  /** Called for every command, every staff check and every error box, so it builds nothing on the way. */
  has(accountId: string, permission: string): boolean {
    const granted = this.grants.get(accountId);
    if (granted) for (const role of granted) if (this.roleAllows(role, permission)) return true;
    return this.isOwner(accountId) && this.roleAllows('owner', permission);
  }

  private isOwner(accountId: string): boolean {
    if (this.owners.includes(accountId)) return true;
    const alias = this.aliases.get(accountId);
    return !!alias && this.owners.includes(alias);
  }

  /** The roles config defines, with their permission patterns. */
  get defined(): Record<string, string[]> { return this.roles; }

  /** Roles of any account, online or not (reads the database for someone who isn't). */
  async rolesOfAccount(accountId: string): Promise<string[]> {
    if (this.grants.has(accountId)) return this.rolesOf(accountId);
    const rows = await this.db.selectFrom('sb_account_roles').select('role').where('account_id', '=', accountId).execute();
    const set = new Set(rows.map((r) => r.role));
    if (this.owners.includes(accountId)) set.add('owner');
    return [...set];
  }

  /** `has` for any account, online or not. */
  async check(accountId: string, permission: string): Promise<boolean> {
    return this.allows(await this.rolesOfAccount(accountId), permission);
  }

  /** Every role granted in the database (config owners aren't in it). */
  async holders(): Promise<{ accountId: string; role: string; grantedBy: string; at: string }[]> {
    const rows = await this.db.selectFrom('sb_account_roles').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map((r) => ({ accountId: r.account_id, role: r.role, grantedBy: r.granted_by, at: r.created_at }));
  }

  private allows(roles: string[], permission: string): boolean {
    for (const role of roles) if (this.roleAllows(role, permission)) return true;
    return false;
  }

  private roleAllows(role: string, permission: string): boolean {
    const patterns = this.roles[role];
    if (!patterns) return false;
    for (const pattern of patterns) {
      if (pattern === '*' || pattern === permission) return true;
      if (pattern.endsWith('.*') && permission.length >= pattern.length - 1 && permission.startsWith(pattern.slice(0, -1))) return true;
    }
    return false;
  }

  async grant(accountId: string, role: string, by: string): Promise<boolean> {
    if (!this.roles[role]) return false;
    // Both or neither: a crash between the two must not lose a role someone already had.
    // (Tried again as a whole if two grants lock each other out on MySQL.)
    await withRetry(() => this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('sb_account_roles').where('account_id', '=', accountId).where('role', '=', role).execute();
      await trx.insertInto('sb_account_roles').values({ account_id: accountId, role, granted_by: by, created_at: new Date().toISOString() }).execute();
    }));
    this.grants.get(accountId)?.add(role);
    return true;
  }

  async revoke(accountId: string, role: string): Promise<void> {
    await this.db.deleteFrom('sb_account_roles').where('account_id', '=', accountId).where('role', '=', role).execute();
    this.grants.get(accountId)?.delete(role);
  }
}
