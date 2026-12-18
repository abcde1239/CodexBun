import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [source, output] = process.argv.slice(2);
try {
  const config = JSON.parse(readFileSync(source, "utf8"));
  if (Object.hasOwn(config, "private_key") || config.type === "service_account") throw Error();
  const client = config.client?.find(
    (item) => item.client_info?.android_client_info?.package_name === "dev.codexbun.companion",
  );
  const sender = config.project_info?.project_number;
  const app = client?.client_info?.mobilesdk_app_id;
  const project = config.project_info?.project_id;
  const key = client?.api_key?.[0]?.current_key;
  if (
    typeof sender !== "string" ||
    !/^\d{4,24}$/.test(sender) ||
    typeof app !== "string" ||
    !/^1:\d{4,24}:android:[a-f\d]+$/i.test(app) ||
    app.split(":")[1] !== sender ||
    typeof project !== "string" ||
    !/^[a-z\d-]{3,64}$/.test(project) ||
    typeof key !== "string" ||
    !/^AIza[A-Za-z\d_-]{20,64}$/.test(key)
  )
    throw Error();
  const values = join(output, "values");
  mkdirSync(values, { recursive: true });
  writeFileSync(
    join(values, "codexbun-firebase.xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <string name="google_app_id" translatable="false">${app}</string>
  <string name="gcm_defaultSenderId" translatable="false">${sender}</string>
  <string name="project_id" translatable="false">${project}</string>
  <string name="google_api_key" translatable="false">${key}</string>
</resources>
`,
    { flag: "wx" },
  );
} catch {
  console.error("Expected Firebase Android client configuration for dev.codexbun.companion.");
  process.exitCode = 1;
}
