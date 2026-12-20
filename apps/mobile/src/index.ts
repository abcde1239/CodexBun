import "./platform/startupLocale";
import "./platform/notifications/responseTask";
import { registerRootComponent } from "expo";
import App from "./app/App";
import { startUpdateChecks } from "./platform/updates/appUpdates";
registerRootComponent(App);
startUpdateChecks();
