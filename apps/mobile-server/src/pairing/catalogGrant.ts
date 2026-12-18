import type { Database } from "bun:sqlite";

import type { DevicePermissionChange, DevicePermissions } from "@codexbun/mobile-protocol/pairing";

// Only an explicit catalog consent matching the device credential grants access.
export function catalogGrant(db: Database) {
  db.run(
    "CREATE TABLE IF NOT EXISTS grant_v1 (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS catalog_consent (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL, enabled INTEGER NOT NULL)",
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS pairing_settings (id INTEGER PRIMARY KEY CHECK(id=1), persistent INTEGER NOT NULL)",
  );
  // TEMP rows disappear with the connection, including on abrupt process termination.
  db.run(
    "CREATE TEMP TABLE IF NOT EXISTS temporary_binding (id INTEGER PRIMARY KEY CHECK(id=1), hash TEXT NOT NULL, enabled INTEGER NOT NULL)",
  );

  db.run("CREATE TABLE IF NOT EXISTS mobile_full_access (hash TEXT PRIMARY KEY)");
  db.run("CREATE TEMP TABLE IF NOT EXISTS temp_mobile_full_access (hash TEXT PRIMARY KEY)");
  db.run(
    "CREATE TABLE IF NOT EXISTS mobile_actions (hash TEXT PRIMARY KEY, otherModes INTEGER, createProject INTEGER, createThread INTEGER)",
  );
  db.run(
    "CREATE TEMP TABLE IF NOT EXISTS temp_mobile_actions (hash TEXT PRIMARY KEY, otherModes INTEGER, createProject INTEGER, createThread INTEGER)",
  );
  for (const table of ["mobile_actions", "temp_mobile_actions"]) {
    if (!db.query("SELECT 1 FROM pragma_table_info(?) WHERE name='approveRequests'").get(table))
      db.run(`ALTER TABLE ${table} ADD COLUMN approveRequests INTEGER NOT NULL DEFAULT 0`);
  }
  const allowsFull = (hash: string) =>
    Boolean(
      db
        .query(
          "SELECT hash FROM mobile_full_access WHERE hash=? UNION ALL SELECT hash FROM temp_mobile_full_access WHERE hash=?",
        )
        .get(hash, hash),
    );
  const binding = () =>
    db
      .query(`
    SELECT hash, enabled FROM temporary_binding
    UNION ALL
    SELECT g.hash, c.enabled FROM grant_v1 g JOIN catalog_consent c ON c.id=g.id AND c.hash=g.hash WHERE g.id=1
  `)
      .get() as { hash: string; enabled: number } | null;
  const persistent = () =>
    (
      db.query("SELECT persistent FROM pairing_settings WHERE id=1").get() as {
        persistent: number;
      } | null
    )?.persistent !== 0;
  function permissions(hash: string): DevicePermissions | undefined {
    const row = binding();
    if (!row || row.hash !== hash) return;
    const actions = db
      .query(
        "SELECT * FROM mobile_actions WHERE hash=? UNION ALL SELECT * FROM temp_mobile_actions WHERE hash=?",
      )
      .get(hash, hash) as {
      otherModes: number;
      approveRequests: number;
      createProject: number;
      createThread: number;
    } | null;
    return {
      readProjects: !!row.enabled,
      allowFull: allowsFull(hash),
      otherModes: !!actions?.otherModes,
      approveRequests: !!actions?.approveRequests,
      createProject: !!actions?.createProject,
      createThread: !!actions?.createThread,
    };
  }
  const clear = db.transaction(() => {
    db.run("DELETE FROM mobile_actions");
    db.run("DELETE FROM temp_mobile_actions");
    db.run("DELETE FROM mobile_full_access");
    db.run("DELETE FROM temp_mobile_full_access");
    db.run("DELETE FROM temporary_binding");
    db.run("DELETE FROM catalog_consent");
    db.run("DELETE FROM grant_v1");
  });
  // Unlike mobile_origin (user preference), this tracks the actual authority, including
  // environment overrides and ephemeral tunnels. Never adopt an unscoped legacy grant.
  db.run(
    "CREATE TABLE IF NOT EXISTS binding_scope (id INTEGER PRIMARY KEY CHECK(id=1), origin TEXT NOT NULL)",
  );
  const selectOrigin = db.transaction(
    (origin: string | null, persist?: (value: string) => void) => {
      const previous = db
        .query<{ origin: string }, []>("SELECT origin FROM binding_scope WHERE id=1")
        .get();
      if (origin && previous?.origin === origin) return;
      if (origin) persist?.(origin);
      clear();
      db.run("DELETE FROM binding_scope");
      if (origin) db.run("INSERT INTO binding_scope VALUES (1, ?)", [origin]);
    },
  );
  function save(hash: string, durable: boolean, policy: DevicePermissions) {
    clear();
    const enabled = Number(policy.readProjects);
    db.run(
      durable
        ? "INSERT INTO mobile_actions VALUES (?,?,?,?,?)"
        : "INSERT INTO temp_mobile_actions VALUES (?,?,?,?,?)",
      [
        hash,
        Number(policy.otherModes),
        Number(policy.createProject),
        Number(policy.createThread),
        Number(!!policy.approveRequests),
      ],
    );
    if (policy.allowFull)
      db.run(
        durable
          ? "INSERT INTO mobile_full_access VALUES (?)"
          : "INSERT INTO temp_mobile_full_access VALUES (?)",
        [hash],
      );
    if (durable) {
      db.run("INSERT INTO grant_v1 (id, hash) VALUES (1, ?)", [hash]);
      db.run("INSERT INTO catalog_consent (id, hash, enabled) VALUES (1, ?, ?)", [hash, enabled]);
    } else {
      db.run("INSERT INTO temporary_binding VALUES (1, ?, ?)", [hash, enabled]);
    }
  }
  return {
    selectOrigin,
    get: () => binding()?.hash,
    active: () => {
      const row = binding();
      return row?.enabled ? row.hash : undefined;
    },
    allowsFull,
    permissions,
    updatePermission: db.transaction(
      ({ bindingId, permission, enabled }: DevicePermissionChange) => {
        const policy = permissions(bindingId);
        if (!policy) return false;
        save(bindingId, persistent(), { ...policy, [permission]: enabled });
        return true;
      },
    ),
    set: db.transaction((hash: string, allowFull = false) =>
      save(hash, persistent(), {
        readProjects: true,
        allowFull,
        otherModes: false,
        createProject: false,
        createThread: false,
      }),
    ),
    clear,
    enable: db.transaction((value: boolean) => {
      db.run("UPDATE temporary_binding SET enabled=? WHERE id=1", [Number(value)]);
      db.run("UPDATE catalog_consent SET enabled=? WHERE id=1", [Number(value)]);
    }),
    persistent,
    setPersistent: db.transaction((value: boolean) => {
      const row = binding();
      db.run("INSERT OR REPLACE INTO pairing_settings VALUES (1, ?)", [Number(value)]);
      if (row) save(row.hash, value, permissions(row.hash)!);
    }),
  };
}
