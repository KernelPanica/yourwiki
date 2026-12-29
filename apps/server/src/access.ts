import {defaultAdminAclExceptions,type AdminAclExceptions} from './acl-admin-exceptions.ts';
import type {Statement} from 'better-sqlite3';
import {hiddenByCutover,hiddenByCutoverMany} from './rclone/legacy-visibility.ts';
import type { Database } from './database.ts';
type Action = 'read' | 'write' | 'export';
type Rule = { read: boolean; write: boolean };
type Resource = {
  id: string; parent_id: string | null; owner_id: string; group_id: string;
  policy: string; group_policies: string; user_policies: string;
  inherit_permissions: number; export_disabled: number; trashed: number;
};
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function parse(value: string): Record<string, unknown> {
  try { return record(JSON.parse(value)); } catch { return {}; }
}
function rule(value: unknown): Rule {
  const item = record(value), visible = !Object.hasOwn(item, 'visible') || item.visible === true;
  const write = visible && item.write === true;
  return { read: visible && (item.read === true || write), write };
}

type Actor = {active:number;admin_role:string};
type Settings = {default_policy:string;export_disabled:number};

function resourceChain(resourceId:string,lookup:(id:string)=>Resource|undefined,includeTrashed=false):Resource[]|null {
  const chain:Resource[]=[],seen=new Set<string>();
  let id:string|null=resourceId;
  while(id!==null){
    if(seen.has(id)||chain.length>32)return null;
    seen.add(id);
    const item=lookup(id);
    if(!item||item.trashed&&!includeTrashed)return null;
    chain.push(item);id=item.parent_id;
  }
  return chain;
}

function policyAllows(userId:string,action:Action,user:Actor,chain:Resource[],settings:Settings,
  memberships:()=>ReadonlySet<string>,registered:()=>boolean,exceptions:AdminAclExceptions):boolean {
  const basicAction=action==='export'?'read':action;
  let permitted=user.admin_role==='simple'?(basicAction==='read'?exceptions.simpleRead:exceptions.simpleWrite):user.admin_role==='giga'?(basicAction==='read'?exceptions.gigaRead:exceptions.gigaWrite):false;
  if(!permitted){
    const groups=memberships();
    const source=chain.find(item=>!item.inherit_permissions||item.parent_id===null)!;
    let personal:Rule|undefined;
    for(const item of chain){
      const policies=parse(item.user_policies);
      if(Object.hasOwn(policies,userId)){personal=rule(policies[userId]);break;}
      if(!item.inherit_permissions)break;
    }
    if(personal)permitted=personal[basicAction];
    else{
      const additional=source.inherit_permissions&&source.parent_id===null?{}:parse(source.group_policies);
      const matching=Object.entries(additional).filter(([group])=>groups.has(group));
      if(matching.length)permitted=matching.some(([,value])=>rule(value)[basicAction]);
      else{
        const policy=parse(source.inherit_permissions&&source.parent_id===null?settings.default_policy:source.policy);
        const scope=userId===source.owner_id?'owner':groups.has(source.group_id)?'group':'everyone';
        permitted=!(scope==='everyone'&&registered())&&rule(policy[scope])[basicAction];
      }
    }
  }
  if(!permitted)return false;
  return action!=='export'||(user.admin_role==='giga'&&exceptions.gigaExport)||(!settings.export_disabled&&!chain.some(item=>item.export_disabled));
}

export class AccessService {
  private cache = new Map<string, boolean>();
  private epoch = -1;
  private db: Database;
  constructor(db: Database) { this.db = db; }
  private statements = new Map<string, ReturnType<Database['prepare']>>();
  // Cache SQL compilation, never rows or permission decisions across transactions.
  private statement(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.statements.set(sql, statement); }
    return statement;
  }


  async allows(userId: string, resourceId: string, action: Action): Promise<boolean> {
    if (!['read', 'write', 'export'].includes(action)) return false;
    // Never retain a decision based on uncommitted state: epoch values can be
    // reused after rollback (ABA) by an unrelated subsequent transaction.
    if (this.db.inTransaction) return (await this.evaluate(userId, resourceId, action));
    const state = (await this.statement('SELECT acl_epoch FROM app_state WHERE id=1').get()) as { acl_epoch: number };
    if (state.acl_epoch !== this.epoch) { this.cache.clear(); this.epoch = state.acl_epoch; }
    const key = JSON.stringify([userId, resourceId, action]);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const allowed = (await this.evaluate(userId, resourceId, action));
    if (this.cache.size >= 2048) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, allowed);
    return allowed;
  }

  /** Shared authorization boundary for original or source-equivalent byte delivery. */
  async allowsSourceDelivery(userId: string, resourceId: string): Promise<boolean> {
    return (await this.allows(userId, resourceId, 'export'));
  }

  /** Metadata only: retained ACLs may reveal trash/deletion state, never file bytes.
   * Evaluate afresh because callers may be inside a consistent read transaction. */
  async allowsMetadata(userId: string, resourceId: string): Promise<boolean> {
    return (await this.evaluate(userId, resourceId, 'read', true));
  }

  /** Request-local ACL facts. The caller owns the synchronous read transaction. */
  async forReadSnapshot(userId:string,resourceIds:readonly string[]):Promise<{allows(resourceId:string,action:Action):boolean}> {
    if(!this.db.inTransaction||(await this.db.pragma('query_only',{simple:true}))!==1)
      throw new Error('ACL snapshots require an active read transaction');
    const user=(await this.statement('SELECT active,admin_role FROM users WHERE id=?').get(userId)) as Actor|undefined;
    const settings=(await this.statement('SELECT default_policy,export_disabled FROM app_state WHERE id=1').get()) as Settings;
    const groups=new Set(((await this.statement('SELECT group_id FROM memberships WHERE user_id=?').all(userId)) as {group_id:string}[]).map(row=>row.group_id));
    const registered=Boolean((await this.statement('SELECT 1 FROM yourspace_registrations WHERE user_id=?').get(userId)));
    const ids=[...new Set(resourceIds)];
    const selectedIds='dialect' in this.db&&this.db.dialect==='postgres'
      ? 'jsonb_array_elements_text(CAST(? AS jsonb)) AS selected_ids(value)'
      : 'json_each(?)';
    const rows=ids.length?(await this.statement(`WITH RECURSIVE ancestry(id,depth) AS (
      SELECT value,0 FROM ${selectedIds}
      UNION SELECT r.parent_id,a.depth+1 FROM resources r JOIN ancestry a ON a.id=r.id
      WHERE r.parent_id IS NOT NULL AND a.depth<32
    ) SELECT DISTINCT r.id,r.parent_id,r.owner_id,r.group_id,r.policy,r.group_policies,r.user_policies,
      r.inherit_permissions,r.export_disabled,r.trashed FROM resources r JOIN ancestry a ON a.id=r.id`)
      .all(JSON.stringify(ids))) as Resource[]:[];
    const resources=new Map(rows.map(row=>[row.id,row]));
    const hidden=(await hiddenByCutoverMany(this.db,[...resources.keys()]));
    return {allows:(resourceId,action)=>{
      if(!this.db.inTransaction)throw new Error('ACL snapshot transaction has ended');
      if(!['read','write','export'].includes(action)||!user||user.active!==1||hidden.has(resourceId))return false;
      const chain=resourceChain(resourceId,id=>resources.get(id));
      return chain!==null&&policyAllows(userId,action,user,chain,settings,()=>groups,()=>registered,this.db.adminAclExceptions??defaultAdminAclExceptions);
    }};
  }

  private async evaluate(userId: string, resourceId: string, action: Action, includeTrashed = false): Promise<boolean> {
    const user=(await this.statement('SELECT active,admin_role FROM users WHERE id=?').get(userId)) as Actor|undefined;
    if(!user||user.active!==1||(await hiddenByCutover(this.db,resourceId)))return false;
    const loaded=new Map<string,Resource>();let next:string|null=resourceId;while(next!==null&&!loaded.has(next)&&loaded.size<=33){const item=await this.statement('SELECT * FROM resources WHERE id=?').get(next) as Resource|undefined;if(!item)break;loaded.set(next,item);next=item.parent_id;}const chain=resourceChain(resourceId,id=>loaded.get(id),includeTrashed);
    if(chain===null)return false;
    const settings=(await this.statement('SELECT default_policy,export_disabled FROM app_state WHERE id=1').get()) as Settings;
    const memberships=new Set(((await this.statement('SELECT group_id FROM memberships WHERE user_id=?').all(userId)) as {group_id:string}[]).map(row=>row.group_id));const registered=Boolean(await this.statement('SELECT 1 FROM yourspace_registrations WHERE user_id=?').get(userId));return policyAllows(userId,action,user,chain,settings,()=>memberships,()=>registered,this.db.adminAclExceptions??defaultAdminAclExceptions);
  }
}
