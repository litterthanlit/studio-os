/** The menus of a Mac app, and the same with Ctrl on Linux. */
import { Menu, type MenuItemConstructorOptions } from "electron";
import type { Recent, Shown } from "./shared";

export type MenuActions = {
  openApp(): void;
  openRecent(folder: string): void;
  closeApp(): void;
  reload(): void;
  toggleTerminal(): void;
  goTo(place: Shown["place"]): void;
  zoom(by: -1 | 0 | 1): void;
  inspect(): void;
  guide(): void;
};

export type MenuState = { recent: Recent[]; open: boolean };

export function menuTemplate(platform: NodeJS.Platform, { recent, open }: MenuState, actions: MenuActions): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const studio: MenuItemConstructorOptions[] = [
    { role: "about", label: "About Studio OS" },
    { type: "separator" },
    ...(mac ? [{ role: "services" }, { type: "separator" }, { role: "hide", label: "Hide Studio OS" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }] satisfies MenuItemConstructorOptions[] : []),
    { role: "quit", label: "Quit Studio OS" },
  ];
  return [
    { label: "Studio OS", submenu: studio },
    {
      label: "File",
      submenu: [
        { label: "Open App…", accelerator: "CmdOrCtrl+O", click: () => actions.openApp() },
        {
          label: "Open Recent",
          enabled: recent.length > 0,
          submenu: recent.map(({ folder, name }) => ({ label: name, toolTip: folder, click: () => actions.openRecent(folder) })),
        },
        { type: "separator" },
        { label: "Close App", enabled: open, click: () => actions.closeApp() },
        { role: "close", label: "Close Window" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => actions.reload() },
        { label: "Show or Hide Terminal", accelerator: "CmdOrCtrl+J", enabled: open, click: () => actions.toggleTerminal() },
        { type: "separator" },
        { label: "App", accelerator: "CmdOrCtrl+1", click: () => actions.goTo("app") },
        { label: "Canvas", accelerator: "CmdOrCtrl+2", click: () => actions.goTo("canvas") },
        { type: "separator" },
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: () => actions.zoom(0) },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => actions.zoom(1) },
        // The same key without Shift.
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", visible: false, acceleratorWorksWhenHidden: true, click: () => actions.zoom(1) },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => actions.zoom(-1) },
        { role: "togglefullscreen", label: "Full Screen" },
        { type: "separator" },
        { label: "Developer Tools", accelerator: "Alt+CmdOrCtrl+I", enabled: open, click: () => actions.inspect() },
      ],
    },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "Studio OS Guide", click: () => actions.guide() }] },
  ];
}

export const setMenu = (state: MenuState, actions: MenuActions) =>
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(process.platform, state, actions)));
