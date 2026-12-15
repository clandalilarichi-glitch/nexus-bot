import { pool } from "../database/database.js";

function validId(value) { return /^\d{17,20}$/.test(String(value || "")); }

export async function syncEconomyRoleSalaries(guildId, salaries = []) {
  if (!validId(guildId) || !Array.isArray(salaries)) return;
  const normalized = salaries.filter(item => validId(item.role_id) &&
    Number.isSafeInteger(item.amount) && item.amount > 0 && item.amount <= 10000000 &&
    typeof item.enabled === "boolean");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const configured = new Set(normalized.map(item => item.role_id));
    for (const item of normalized) {
      await client.query(
        `INSERT INTO economy_role_salaries (guild_id,role_id,amount,enabled,updated_at)
         VALUES ($1,$2,$3,$4,NOW())
         ON CONFLICT (guild_id,role_id) DO UPDATE SET amount=EXCLUDED.amount,enabled=EXCLUDED.enabled,updated_at=NOW()`,
        [guildId,item.role_id,item.amount,item.enabled]
      );
    }
    if (configured.size) {
      await client.query("UPDATE economy_role_salaries SET enabled=FALSE,updated_at=NOW() WHERE guild_id=$1 AND NOT (role_id = ANY($2::varchar[]))", [guildId,[...configured]]);
    } else {
      await client.query("UPDATE economy_role_salaries SET enabled=FALSE,updated_at=NOW() WHERE guild_id=$1", [guildId]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function processRoleSalaryPayments(client) {
  for (const guild of client.guilds.cache.values()) {
    let salaries;
    try {
      const result = await pool.query("SELECT role_id,amount FROM economy_role_salaries WHERE guild_id=$1 AND enabled=TRUE", [guild.id]);
      salaries = result.rows;
    } catch (error) {
      console.error("[ECONOMÍA] No se pudieron leer salarios:", error);
      continue;
    }
    if (!salaries.length) continue;
    const roleAmounts = new Map(salaries.map(item => [item.role_id,Number(item.amount)]));
    await guild.members.fetch().catch(() => null);
    for (const member of guild.members.cache.values()) {
      if (member.user.bot) continue;
      const eligible = [...member.roles.cache.keys()]
        .map(roleId => ({ roleId, amount: roleAmounts.get(roleId) || 0 }))
        .filter(item => item.amount > 0)
        .sort((a,b) => b.amount-a.amount);
      if (!eligible.length) continue;
      const selected = eligible[0];
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [guild.id + ":" + member.id + ":role-salary"]);
        const previous = await db.query(
          "SELECT claimed_at FROM economy_salary_claims WHERE guild_id=$1 AND user_id=$2 FOR UPDATE",
          [guild.id,member.id]
        );
        if (previous.rowCount && Date.now() - new Date(previous.rows[0].claimed_at).getTime() < 24 * 60 * 60 * 1000) {
          await db.query("COMMIT");
          continue;
        }
        await db.query("INSERT INTO economy_wallets (guild_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [guild.id,member.id]);
        const wallet = await db.query("SELECT balance FROM economy_wallets WHERE guild_id=$1 AND user_id=$2 FOR UPDATE", [guild.id,member.id]);
        const balance = Number(wallet.rows[0].balance) + selected.amount;
        if (!Number.isSafeInteger(balance)) throw new Error("Saldo de salario no válido.");
        await db.query(
          "INSERT INTO economy_salary_claims (guild_id,user_id,role_id,amount,claimed_at) VALUES ($1,$2,$3,$4,NOW()) ON CONFLICT (guild_id,user_id) DO UPDATE SET role_id=EXCLUDED.role_id,amount=EXCLUDED.amount,claimed_at=NOW()",
          [guild.id,member.id,selected.roleId,selected.amount]
        );
        await db.query(
          `INSERT INTO economy_transactions (guild_id,user_id,amount,balance_after,transaction_type,idempotency_key,metadata)
           VALUES ($1,$2,$3,$4,'role_salary',$5,$6::jsonb)`,
          [guild.id,member.id,selected.amount,balance,`role-salary:${guild.id}:${member.id}:${Date.now()}`,JSON.stringify({roleId:selected.roleId,paidAt:new Date().toISOString()})]
        );
        await db.query(
          "UPDATE economy_wallets SET balance=$3,lifetime_earned=lifetime_earned+$4,updated_at=NOW() WHERE guild_id=$1 AND user_id=$2",
          [guild.id,member.id,balance,selected.amount]
        );
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK").catch(() => {});
        console.error("[ECONOMÍA] Error pagando salario:", guild.id,member.id,error);
      } finally { db.release(); }
    }
  }
}
