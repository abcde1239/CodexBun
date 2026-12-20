[Setup]
AppId=com.xiaoyou.codexbun.windows
AppName=CodexBun
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}.0
VersionInfoTextVersion={#AppVersion}
VersionInfoProductVersion={#AppVersion}.0
VersionInfoProductTextVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\CodexBun
DefaultGroupName=CodexBun
DisableDirPage=no
DisableProgramGroupPage=yes
UsePreviousTasks=yes
AllowNoIcons=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
WizardStyle=modern
OutputDir={#Stage}
OutputBaseFilename=CodexBun-Windows-x64-Setup
SetupIconFile={#ProductIcon}
UninstallDisplayIcon={app}\Resources\app.ico
Compression=lzma2/fast
SolidCompression=yes

[Languages]
Name: "zh"; MessagesFile: "ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked
Name: "loginautostart"; Description: "{cm:LoginAutostart}"; Flags: unchecked

[Files]
Source: "{#Stage}\CodexBun\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Stage}\CheckEngine.exe"; Flags: dontcopy

[Icons]
Name: "{group}\CodexBun"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; IconFilename: "{app}\Resources\app.ico"; AppUserModelID: "com.xiaoyou.codexbun.windows"
Name: "{userdesktop}\CodexBun"; Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; IconFilename: "{app}\Resources\app.ico"; Tasks: desktopicon; AppUserModelID: "com.xiaoyou.codexbun.windows"

[Registry]
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\com.xiaoyou.codexbun.windows"; ValueName: "DisplayName"; ValueType: string; ValueData: "CodexBun"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\com.xiaoyou.codexbun.windows"; ValueName: "IconUri"; ValueType: string; ValueData: "{app}\Resources\app.ico"
Root: HKCU; Subkey: "Software\Classes\codexbun-notice"; ValueType: string; ValueData: "URL:CodexBun notification"
Root: HKCU; Subkey: "Software\Classes\codexbun-notice"; ValueName: "URL Protocol"; ValueType: string; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\codexbun-notice\shell\open\command"; ValueType: string; ValueData: """{app}\Resources\app\notification-activate.exe"" ""%1"""
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "com.xiaoyou.codexbun.windows"; ValueType: string; ValueData: """{app}\bin\launcher.exe"""; Tasks: loginautostart; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "com.xiaoyou.codexbun.windows"; ValueType: none; Tasks: not loginautostart; Flags: deletevalue

[Run]
Filename: "{app}\bin\launcher.exe"; WorkingDir: "{app}\bin"; Flags: nowait; Check: IsAppUpdate

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""{app}\Resources\app\chromium-native\install-host.ps1"" -Action Uninstall"; Flags: runhidden; RunOnceId: "CodexBunChromiumBridge"; Check: HasChromiumBridge

[UninstallDelete]
Type: files; Name: "{localappdata}\CodexBun\Installer\pending-components.json"

[CustomMessages]
zh.LoginAutostart=登录 Windows 时启动 CodexBun（仅当前用户）
en.LoginAutostart=Start CodexBun when I sign in to Windows (current user only)
zh.DeferredComponentsTitle=可选组件
en.DeferredComponentsTitle=Optional components
zh.DeferredComponentsDescription=选择要在 CodexBun 首次启动时尝试的操作。所选操作可能需要联网。
en.DeferredComponentsDescription=Select the actions to try when CodexBun first launches. They may require internet access.
zh.DeferredComponentsHint=由其他方式管理或无法识别的组件，请通过原安装方式管理。
en.DeferredComponentsHint=Manage externally installed or unidentified components through their original source.
zh.DeferredComponentsWriteFailed=无法保存所选组件，首次启动时不会执行本次选择。
en.DeferredComponentsWriteFailed=Setup could not save these choices for first launch.
zh.DeferredComponentsApply=确认选择
en.DeferredComponentsApply=Confirm choices
zh.DeferredComponentsSkip=跳过
en.DeferredComponentsSkip=Skip
zh.DeferredComponentsDone=完成
en.DeferredComponentsDone=Done
zh.ComponentInventory=正在检查可选组件…
en.ComponentInventory=Checking optional components…
zh.CuaComponent=cua-driver（电脑操控驱动）
en.CuaComponent=cua-driver (computer use driver)
zh.CloudflaredComponent=cloudflared（跨端临时隧道）
en.CloudflaredComponent=cloudflared (temporary tunnel for connected devices)
zh.PdfComponent=PDF（文档工具）
en.PdfComponent=PDF (document tools)
zh.ComponentInstall=安装
en.ComponentInstall=Install
zh.ComponentUpdate=更新 %1 → %2
en.ComponentUpdate=Update %1 to %2
zh.ComponentRepair=修复 %1 → %2
en.ComponentRepair=Repair %1 with %2
zh.ComponentRepairNoVersion=修复至 %1
en.ComponentRepairNoVersion=Repair with %1
zh.PdfMarketUpdate=PDF（文档工具）可从 %1 更新至 %2。启动 CodexBun 后，打开「插件 → 我的插件」，搜索 PDF，在其「管理」菜单选择「更新」（如有）。
en.PdfMarketUpdate=PDF (document tools) has an update from %1 to %2. In CodexBun, open Plugins (插件) and My Plugins (我的插件). Search for PDF and choose Update (更新) in its Manage menu when available.
zh.EngineCancelled=引擎检查已取消。您可以返回，或者退出安装。
en.EngineCancelled=Engine setup was canceled. Go back or exit setup.

[Code]
const
  NoticeKey = 'Software\Classes\codexbun-notice';
  NoticeCommandKey = 'Software\Classes\codexbun-notice\shell\open\command';
  MoveFileReplaceExisting = 1;
  MoveFileWriteThrough = 8;
  ComponentLeaseAccess = $C0010000; { Read, write and delete }
  OpenAlways = 4;
  DeleteOnClose = $04000000;

type
  TComponentOffer = record
    Id, MessageName, Status, InstalledVersion, AvailableVersion, UpdateMode: String;
  end;

var
  InventoryProgress: TOutputMarqueeProgressWizardPage;
  ComponentOffers: array of TComponentOffer;
  DeferredDirectory, DeferredPath: String;
  PendingAtStart: AnsiString;
  PendingExisted, PendingSnapshotOK: Boolean;

function CoCreateGuid(var Id: TGUID): Integer;
  external 'CoCreateGuid@ole32.dll stdcall';
function StringFromGuid2(var Id: TGUID; Buffer: String; Size: Integer): Integer;
  external 'StringFromGUID2@ole32.dll stdcall';
function MoveFileEx(ExistingFile, NewFile: String; Flags: DWORD): Boolean;
  external 'MoveFileExW@kernel32.dll stdcall';
function CreateFile(Name: String; Access, ShareMode, Security, Creation, Flags, Template: DWORD): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

function OpenProcess(Access: DWORD; Inherit: Boolean; ProcessId: DWORD): THandle;
  external 'OpenProcess@kernel32.dll stdcall';
function WaitForSingleObject(Handle: THandle; Milliseconds: DWORD): DWORD;
  external 'WaitForSingleObject@kernel32.dll stdcall';

function IsAppUpdate(): Boolean;
begin
  Result := WizardSilent and (StrToIntDef(ExpandConstant('{param:CODEXBUNUPDATE|0}'), 0) > 0);
end;

function HasChromiumBridge(): Boolean;
begin
  Result := FileExists(ExpandConstant('{app}\Resources\app\chromium-native\install-host.ps1'));
end;

function ReadPending(var Exists: Boolean; var Bytes: AnsiString): Boolean;
var
  Size: Integer;
begin
  Result := False;
  Exists := FileExists(DeferredPath);
  Bytes := '';
  if not Exists then begin
    Result := not DirExists(DeferredPath);
    Exit;
  end;
  if not FileSize(DeferredPath, Size) or (Size > 4096) then Exit;
  Result := LoadStringFromFile(DeferredPath, Bytes) and (Length(Bytes) = Size);
end;

procedure InitializeWizard();
begin
  if not WizardSilent then begin
    DeferredDirectory := ExpandConstant('{localappdata}\CodexBun\Installer');
    DeferredPath := AddBackslash(DeferredDirectory) + 'pending-components.json';
    PendingSnapshotOK := ReadPending(PendingExisted, PendingAtStart);
    InventoryProgress := CreateOutputMarqueeProgressPage(
      CustomMessage('DeferredComponentsTitle'), CustomMessage('ComponentInventory'));
  end;
end;

function ReadComponentInventory(var Output: String): Boolean;
var
  Code: Integer;
  Captured: TExecOutput;
begin
  Result := False;
  try
    if not ExecAndCaptureOutput(ExpandConstant('{app}\bin\bun.exe'),
      ExpandConstant('--no-env-file "{app}\Resources\app\installer-inventory.js" --user-data "{localappdata}\com.xiaoyou.codexbun\stable"'),
      ExpandConstant('{app}\bin'), SW_HIDE, ewWaitUntilTerminated, Code, Captured) then Exit;
    if (Code <> 0) or Captured.Error or (GetArrayLength(Captured.StdOut) <> 1) then Exit;
    Output := Trim(Captured.StdOut[0]);
    Result := (Output <> '') and (Length(Output) <= 4096);
  except
    Log('Could not capture optional component inventory.');
  end;
end;

function TakeToken(const Source: String; var Position: Integer; const Token: String): Boolean;
begin
  while (Position <= Length(Source)) and (Source[Position] <= ' ') do
    Position := Position + 1;
  Result := Copy(Source, Position, Length(Token)) = Token;
  if Result then Position := Position + Length(Token);
end;

{ The inventory protocol carries ASCII identifiers, statuses and version tokens.
  Reject escapes before any version can reach the user-consent file. }
function TakeQuotedToken(const Source: String; var Position: Integer; var Value: String): Boolean;
var
  First: Integer;
  C: Char;
begin
  Result := False;
  if not TakeToken(Source, Position, '"') then Exit;
  First := Position;
  while (Position <= Length(Source)) and (Source[Position] <> '"') do begin
    C := Source[Position];
    if not (((C >= 'a') and (C <= 'z')) or ((C >= 'A') and (C <= 'Z')) or
      ((C >= '0') and (C <= '9')) or (C = '.') or (C = '-') or (C = '+') or (C = '_')) then Exit;
    Position := Position + 1;
  end;
  if (Position > Length(Source)) or (Position = First) or (Position - First > 48) then Exit;
  Value := Copy(Source, First, Position - First);
  Position := Position + 1;
  Result := True;
end;

function IsVersionToken(const Value: String): Boolean;
begin
  Result := (Value <> '') and (Value[1] >= '0') and (Value[1] <= '9') and (Pos('_', Value) = 0);
end;

procedure DescribeComponents();
begin
  SetArrayLength(ComponentOffers, 3);
  ComponentOffers[0].Id := 'cua-driver';
  ComponentOffers[0].MessageName := 'CuaComponent';
  ComponentOffers[1].Id := 'cloudflared';
  ComponentOffers[1].MessageName := 'CloudflaredComponent';
  ComponentOffers[2].Id := 'pdf';
  ComponentOffers[2].MessageName := 'PdfComponent';
end;

function ReadComponentRow(const Source: String; var Position: Integer; var Offer: TComponentOffer): Boolean;
var
  Key, Value: String;
begin
  Result := False;
  if not TakeToken(Source, Position, '{') then Exit;
  repeat
    if not TakeQuotedToken(Source, Position, Key) then Exit;
    if not TakeToken(Source, Position, ':') then Exit;
    if not TakeQuotedToken(Source, Position, Value) then Exit;
    if (Key = 'status') and (Offer.Status = '') then Offer.Status := Value
    else if (Key = 'installedVersion') and (Offer.InstalledVersion = '') and IsVersionToken(Value) then
      Offer.InstalledVersion := Value
    else if (Key = 'availableVersion') and (Offer.AvailableVersion = '') and IsVersionToken(Value) then
      Offer.AvailableVersion := Value
    else if (Key = 'updateMode') and (Offer.Id = 'pdf') and (Offer.UpdateMode = '') and
      (Value = 'plugin-market') then Offer.UpdateMode := Value
    else Exit;
  until not TakeToken(Source, Position, ',');
  Result := TakeToken(Source, Position, '}') and
    ((Offer.Status = 'missing') or (Offer.Status = 'compatible') or
     (Offer.Status = 'incompatible') or (Offer.Status = 'unknown'));
end;

function ReadComponentRows(const Source: String; var Position: Integer): Boolean;
var
  Id: String;
  Index: Integer;
begin
  Result := False;
  if not TakeToken(Source, Position, '{') then Exit;
  if TakeToken(Source, Position, '}') then begin
    Result := True;
    Exit;
  end;
  repeat
    if not TakeQuotedToken(Source, Position, Id) then Exit;
    if not TakeToken(Source, Position, ':') then Exit;
    Index := 0;
    while (Index < GetArrayLength(ComponentOffers)) and (ComponentOffers[Index].Id <> Id) do
      Index := Index + 1;
    if Index = GetArrayLength(ComponentOffers) then Exit;
    if ComponentOffers[Index].Status <> '' then Exit;
    if not ReadComponentRow(Source, Position, ComponentOffers[Index]) then Exit;
  until not TakeToken(Source, Position, ',');
  Result := TakeToken(Source, Position, '}');
end;

function ReadComponentOffers(const Source: String): Boolean;
var
  Key: String;
  Position: Integer;
  HaveVersion, HaveComponents: Boolean;
begin
  DescribeComponents();
  Result := False;
  Position := 1;
  HaveVersion := False;
  HaveComponents := False;
  if not TakeToken(Source, Position, '{') then Exit;
  repeat
    if not TakeQuotedToken(Source, Position, Key) then Exit;
    if not TakeToken(Source, Position, ':') then Exit;
    if (Key = 'version') and not HaveVersion then begin
      HaveVersion := TakeToken(Source, Position, '1');
      if not HaveVersion then Exit;
    end else if (Key = 'components') and not HaveComponents then begin
      HaveComponents := ReadComponentRows(Source, Position);
      if not HaveComponents then Exit;
    end else Exit;
  until not TakeToken(Source, Position, ',');
  Result := HaveVersion and HaveComponents and TakeToken(Source, Position, '}') and
    (Position > Length(Source));
end;

function PublishDeferredComponents(Components: String): Boolean;
var
  Id: TGUID;
  GuidBuffer, RequestId, TempFile, Payload: String;
begin
  Result := False;
  if CoCreateGuid(Id) <> 0 then Exit;
  GuidBuffer := StringOfChar(#0, 39);
  if StringFromGuid2(Id, GuidBuffer, Length(GuidBuffer)) <> 39 then Exit;
  RequestId := Copy(GuidBuffer, 2, 36);
  { IDs and validated versions are ASCII. Publish one complete consent request. }
  Payload := Format('{"version":2,"requestId":"%s","components":[%s]}', [RequestId, Components]);
  TempFile := AddBackslash(DeferredDirectory) + RequestId + '.tmp';
  try
    if SaveStringToFile(TempFile, Payload, False) then
      Result := MoveFileEx(TempFile, DeferredPath, MoveFileReplaceExisting or MoveFileWriteThrough);
  finally
    if not Result then DeleteFile(TempFile);
  end;
end;

function CommitDeferredComponents(const Components: String): Boolean;
var
  Lease: THandle;
  Exists: Boolean;
  Bytes: AnsiString;
begin
  Result := False;
  if not PendingSnapshotOK then Exit;
  if (Components = '') and not PendingExisted then begin
    Result := True;
    Exit;
  end;
  if not ForceDirectories(DeferredDirectory) then Exit;
  { Share the first-launch consumer's kernel lease. Compare under the lease so
    a concurrent Setup's newer request and an active consumer are both preserved. }
  Lease := CreateFile(AddBackslash(DeferredDirectory) + 'component-processing.lock',
    ComponentLeaseAccess, 0, 0, OpenAlways, DeleteOnClose, 0);
  if Lease = THandle(-1) then Exit;
  try
    if not ReadPending(Exists, Bytes) then Exit;
    if (Exists <> PendingExisted) or (Bytes <> PendingAtStart) then Exit;
    if Components <> '' then Result := PublishDeferredComponents(Components)
    else Result := DeleteFile(DeferredPath);
  finally
    CloseHandle(Lease);
  end;
end;

function DescribeOffer(const Offer: TComponentOffer; var Description, Consent: String): Boolean;
var
  Action, Versions: String;
begin
  Result := False;
  Versions := '';
  if Offer.Status = 'missing' then begin
    Action := 'install';
    Description := CustomMessage('ComponentInstall');
  end else if Offer.Id = 'pdf' then Exit
  else if (Offer.Status = 'compatible') and (Offer.InstalledVersion <> '') and
    (Offer.AvailableVersion <> '') and (Offer.InstalledVersion <> Offer.AvailableVersion) then begin
    Action := 'update';
    Description := FmtMessage(CustomMessage('ComponentUpdate'), [Offer.InstalledVersion, Offer.AvailableVersion]);
  end else if (Offer.Status = 'incompatible') and (Offer.AvailableVersion <> '') then begin
    Action := 'repair';
    if Offer.InstalledVersion <> '' then
      Description := FmtMessage(CustomMessage('ComponentRepair'), [Offer.InstalledVersion, Offer.AvailableVersion])
    else
      Description := FmtMessage(CustomMessage('ComponentRepairNoVersion'), [Offer.AvailableVersion]);
  end else Exit;
  if Action <> 'install' then begin
    Versions := ',"targetVersion":"' + Offer.AvailableVersion + '"';
    if Offer.InstalledVersion <> '' then
      Versions := Versions + ',"fromVersion":"' + Offer.InstalledVersion + '"';
  end;
  Consent := '{"id":"' + Offer.Id + '","action":"' + Action + '"' + Versions + '}';
  Result := True;
end;

function DescribeManualPdfUpdate(const Offer: TComponentOffer): String;
begin
  Result := '';
  if (Offer.Id = 'pdf') and (Offer.Status = 'compatible') and (Offer.UpdateMode = 'plugin-market') and
    (Offer.InstalledVersion <> '') and (Offer.AvailableVersion <> '') and
    (Offer.InstalledVersion <> Offer.AvailableVersion) then
    Result := FmtMessage(CustomMessage('PdfMarketUpdate'), [Offer.InstalledVersion, Offer.AvailableVersion]);
end;

function ConfirmComponentOffers(): String;
var
  Form: TSetupForm;
  Choices: TNewCheckListBox;
  Intro, Hint: TNewStaticText;
  ConfirmButton, SkipButton: TNewButton;
  Consents: TArrayOfString;
  Description, Consent, ManualPdfUpdate: String;
  Index, Count, ButtonWidth: Integer;
begin
  Result := '';
  ManualPdfUpdate := '';
  Form := CreateCustomForm(460, 260, False, False);
  try
    Form.Caption := CustomMessage('DeferredComponentsTitle');
    Intro := TNewStaticText.Create(Form);
    Intro.Parent := Form;
    Intro.AutoSize := False;
    Intro.WordWrap := True;
    Intro.Caption := CustomMessage('DeferredComponentsDescription');
    Intro.SetBounds(ScaleX(12), ScaleY(12), Form.ClientWidth - ScaleX(24), ScaleY(35));
    Intro.AdjustHeight();

    Choices := TNewCheckListBox.Create(Form);
    Choices.Parent := Form;
    Choices.SetBounds(ScaleX(12), Intro.Top + Intro.Height + ScaleY(8),
      Form.ClientWidth - ScaleX(24), ScaleY(120));
    for Index := 0 to GetArrayLength(ComponentOffers) - 1 do begin
      if DescribeOffer(ComponentOffers[Index], Description, Consent) then begin
        Choices.AddCheckBox(CustomMessage(ComponentOffers[Index].MessageName) + ' — ' + Description, '',
          0, False, True, False, False, nil);
        Count := GetArrayLength(Consents);
        SetArrayLength(Consents, Count + 1);
        Consents[Count] := Consent;
      end else if ComponentOffers[Index].Id = 'pdf' then
        ManualPdfUpdate := DescribeManualPdfUpdate(ComponentOffers[Index]);
    end;
    if (Choices.Items.Count = 0) and (ManualPdfUpdate = '') then Exit;

    Hint := TNewStaticText.Create(Form);
    Hint.Parent := Form;
    Hint.AutoSize := False;
    Hint.WordWrap := True;
    Hint.Caption := CustomMessage('DeferredComponentsHint');
    Hint.SetBounds(ScaleX(12), Choices.Top + Choices.Height + ScaleY(8),
      Form.ClientWidth - ScaleX(24), ScaleY(30));
    if Choices.Items.Count = 0 then begin
      Choices.Visible := False;
      Intro.Visible := False;
      Hint.Top := ScaleY(12);
      Hint.Caption := ManualPdfUpdate;
    end else if ManualPdfUpdate <> '' then
      Hint.Caption := Hint.Caption + #13#10#13#10 + ManualPdfUpdate;
    Hint.AdjustHeight();

    ConfirmButton := TNewButton.Create(Form);
    ConfirmButton.Parent := Form;
    ConfirmButton.Caption := CustomMessage('DeferredComponentsApply');
    ConfirmButton.ModalResult := mrOk;
    SkipButton := TNewButton.Create(Form);
    SkipButton.Parent := Form;
    SkipButton.Caption := CustomMessage('DeferredComponentsSkip');
    if Choices.Items.Count = 0 then begin
      ConfirmButton.Visible := False;
      SkipButton.Caption := CustomMessage('DeferredComponentsDone');
    end;
    SkipButton.ModalResult := mrCancel;
    SkipButton.Cancel := True;
    SkipButton.Default := True;
    ButtonWidth := Form.CalculateButtonWidth([ConfirmButton.Caption, SkipButton.Caption]);
    SkipButton.SetBounds(Form.ClientWidth - ScaleX(12) - ButtonWidth,
      Hint.Top + Hint.Height + ScaleY(12), ButtonWidth, ScaleY(23));
    ConfirmButton.SetBounds(SkipButton.Left - ScaleX(8) - ButtonWidth,
      SkipButton.Top, ButtonWidth, SkipButton.Height);
    Form.ClientHeight := SkipButton.Top + SkipButton.Height + ScaleY(12);
    if Choices.Items.Count = 0 then Form.ActiveControl := SkipButton
    else Form.ActiveControl := Choices;
    if Form.ShowModal() <> mrOk then Exit;

    for Index := 0 to Choices.Items.Count - 1 do begin
      if Choices.Checked[Index] then begin
        if Result <> '' then Result := Result + ',';
        Result := Result + Consents[Index];
      end;
    end;
  finally
    Form.Free();
  end;
end;

procedure QueueDeferredComponents();
var
  Inventory, Components: String;
  ReadOK: Boolean;
begin
  if WizardSilent then Exit;
  InventoryProgress.Show();
  try
    InventoryProgress.Animate();
    ReadOK := ReadComponentInventory(Inventory);
  finally
    InventoryProgress.Hide();
  end;
  Components := '';
  if ReadOK and ReadComponentOffers(Inventory) then
    Components := ConfirmComponentOffers()
  else
    Log('Optional component inventory was unavailable or invalid.');
  if not CommitDeferredComponents(Components) then begin
    Log('Could not commit deferred component selections. The request or lease may have changed.');
    if Components <> '' then
      SuppressibleMsgBox(CustomMessage('DeferredComponentsWriteFailed'), mbInformation, MB_OK, IDOK);
  end;
end;

function MatchesNoticeCommand(const Handler, Directory: String): Boolean;
begin
  Result := (Directory <> '') and (CompareText(Trim(Handler), '"' + AddBackslash(Directory) +
    'Resources\app\notification-activate.exe" "%1"') = 0);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Handler: String;
begin
  if CurUninstallStep <> usPostUninstall then Exit;
  { Another installation may have taken over the protocol since setup. }
  if not RegQueryStringValue(HKCU, NoticeCommandKey, '', Handler) then Exit;
  if not MatchesNoticeCommand(Handler, ExpandConstant('{app}')) then Exit;
  RegDeleteValue(HKCU, NoticeCommandKey, '');
  RegDeleteKeyIfEmpty(HKCU, NoticeCommandKey);
  RegDeleteKeyIfEmpty(HKCU, NoticeKey + '\shell\open');
  RegDeleteKeyIfEmpty(HKCU, NoticeKey + '\shell');
  RegDeleteValue(HKCU, NoticeKey, 'URL Protocol');
  RegDeleteValue(HKCU, NoticeKey, '');
  RegDeleteKeyIfEmpty(HKCU, NoticeKey);
end;

function IsCodexBunNoticeHandler(Handler: String): Boolean;
var
  ClosingQuote: Integer;
  Executable: String;
  Parent, PreviousDir: String;
begin
  Result := True;
  if MatchesNoticeCommand(Handler, ExpandConstant('{app}')) then Exit;
  if RegQueryStringValue(HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\com.xiaoyou.codexbun.windows_is1',
    'Inno Setup: App Path', PreviousDir) then begin
    Result := MatchesNoticeCommand(Handler, PreviousDir);
    Exit;
  end;
  { Older registrations may predate the Inno uninstall record. }
  Result := False;
  Handler := Trim(Handler);
  if (Length(Handler) < 2) or (Handler[1] <> '"') then Exit;
  ClosingQuote := Pos('"', Copy(Handler, 2, Length(Handler)));
  if ClosingQuote <= 0 then Exit;
  if CompareText(Copy(Handler, ClosingQuote + 2, Length(Handler)), ' "%1"') <> 0 then Exit;
  Executable := Copy(Handler, 2, ClosingQuote - 1);
  if CompareText(ExtractFileName(Executable), 'notification-activate.exe') <> 0 then Exit;
  Parent := ExtractFileDir(Executable);
  if CompareText(ExtractFileName(Parent), 'app') <> 0 then Exit;
  Parent := ExtractFileDir(Parent);
  if CompareText(ExtractFileName(Parent), 'Resources') <> 0 then Exit;
  Parent := ExtractFileDir(Parent);
  Result := CompareText(ExtractFileName(Parent), 'CodexBun') = 0;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Handler: String;
  HostProcess: THandle;
begin
  Result := '';
  if IsAppUpdate() then begin
    HostProcess := OpenProcess($00100000, False, StrToInt(ExpandConstant('{param:CODEXBUNUPDATE|0}')));
    if HostProcess = 0 then begin
      Code := DLLGetLastError();
      { ERROR_INVALID_PARAMETER means the host already exited. }
      if Code <> 87 then begin
        Result := SysErrorMessage(Code);
        Exit;
      end;
    end else begin
      try
        if WaitForSingleObject(HostProcess, 60000) <> 0 then begin
          Result := 'CodexBun is still running. Close it and retry the update.';
          Exit;
        end;
      finally
        CloseHandle(HostProcess);
      end;
    end;
  end;
  if RegQueryStringValue(HKCU, NoticeCommandKey, '', Handler) and
    not IsCodexBunNoticeHandler(Handler) then begin
    Result := 'The codexbun-notice protocol is already registered to another application.';
    Exit;
  end;
  if WizardSilent then Exit;
  ExtractTemporaryFile('CheckEngine.exe');
  if not Exec(ExpandConstant('{tmp}\CheckEngine.exe'), '--lang=' + ActiveLanguage, ExpandConstant('{tmp}'), SW_SHOW,
    ewWaitUntilTerminated, Code) then
    Result := SysErrorMessage(Code)
  else if Code <> 0 then
    Result := CustomMessage('EngineCancelled');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then QueueDeferredComponents();
end;
