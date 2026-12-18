import "./responseTask";
import { registerRootComponent } from "expo";
import App from "./App";
import { startUpdateChecks } from "./appUpdates";
registerRootComponent(App);
startUpdateChecks();
