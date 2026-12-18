export function commandEnvironment(): NodeJS.ProcessEnv {
  const allowed =
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMFILES|PROGRAMFILES\(X86\)|COMSPEC|SSH_AUTH_SOCK|XDG_CONFIG_HOME)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
}
