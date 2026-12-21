import { posix, win32 } from "node:path";

const LABEL = "dev.kipi.daemon";
const TASK = "Kipi daemon";

type Step = readonly [command: string, ...args: Array<string>];

export interface Service {
  readonly path: string;
  readonly content: string;
  readonly encoding?: "utf16le";
  readonly unload?: Step;
  readonly start: ReadonlyArray<Step>;
  readonly stop: ReadonlyArray<Step>;
}

const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** One argument as Windows splits a command line (CommandLineToArgvW): quoted, backslashes doubled before a quote. */
const winArg = (arg: string) =>
  `"${arg.replaceAll(/(\\*)"/g, String.raw`$1$1\"`).replace(/(\\+)$/, "$1$1")}"`;

/** systemd's quoting for one ExecStart argument. */
const unitArg = (arg: string) =>
  `"${arg
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`)
    .replaceAll("%", "%%")}"`;

export function service(options: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly uid: number;
  readonly user: string;
  readonly program: ReadonlyArray<string>;
}): Service {
  const { platform, home, uid, user, program } = options;
  if (platform === "darwin") {
    const path = posix.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
    const log = posix.join(home, "Library", "Logs", "kipi-daemon.log");
    const args = program.map((arg) => `    <string>${xml(arg)}</string>`).join("\n");
    return {
      path,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`,
      unload: ["launchctl", "bootout", `gui/${uid}/${LABEL}`],
      start: [["launchctl", "bootstrap", `gui/${uid}`, path]],
      stop: [["launchctl", "bootout", `gui/${uid}/${LABEL}`]],
    };
  }
  if (platform === "linux") {
    return {
      path: posix.join(home, ".config", "systemd", "user", "kipi.service"),
      content: `[Unit]
Description=Kipi daemon: keeps the vault folder in sync with your record

[Service]
ExecStart=${program.map(unitArg).join(" ")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`,
      start: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", "kipi.service"],
      ],
      stop: [["systemctl", "--user", "disable", "--now", "kipi.service"]],
    };
  }
  if (platform === "win32") {
    const [command = "", ...args] = program;
    const path = win32.join(home, "AppData", "Roaming", "kipi", "daemon-task.xml");
    return {
      path,
      encoding: "utf16le",
      content: `\ufeff<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Kipi daemon: keeps the vault folder in sync with your record</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <UserId>${xml(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>999</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(winArg(command))}</Command>
      <Arguments>${xml(args.map(winArg).join(" "))}</Arguments>
    </Exec>
  </Actions>
</Task>
`,
      unload: ["schtasks", "/End", "/TN", TASK],
      start: [
        ["schtasks", "/Create", "/TN", TASK, "/XML", path, "/F"],
        ["schtasks", "/Run", "/TN", TASK],
      ],
      stop: [
        ["schtasks", "/End", "/TN", TASK],
        ["schtasks", "/Delete", "/TN", TASK, "/F"],
      ],
    };
  }
  throw new Error(`kipi daemon install doesn't support ${platform} yet.`);
}
