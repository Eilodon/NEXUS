import { KeyScope } from "./db/auth.js";

export class RequestContext {
  public readonly requestId: string;
  public readonly tenantId: string;
  public readonly keyId: string;
  public readonly actor: string;
  public readonly scope: KeyScope;
  public readonly startedAt: number;

  constructor(args: { requestId: string; tenantId: string; keyId: string; actor: string; scope: KeyScope; startedAt: number }) {
    this.requestId = args.requestId;
    this.tenantId = args.tenantId;
    this.keyId = args.keyId;
    this.actor = args.actor;
    this.scope = args.scope;
    this.startedAt = args.startedAt;
  }
}
