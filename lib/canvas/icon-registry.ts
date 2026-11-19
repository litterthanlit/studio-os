// lib/canvas/icon-registry.ts
// Pure-data curated Lucide icon geometry (extracted from lucide-react v0.574.0, ISC license).
// Shared by canvas renderer, HTML export/server renderer, and TSX export for 0.00% parity drift.

import type { SvgPrimitiveElement } from "./design-node";

const ICON_ALIASES: Record<string, string> = {
  close: "x",
  cross: "x",
  hamburger: "menu",
  dots: "more-horizontal",
  ellipsis: "more-horizontal",
  "dots-vertical": "more-vertical",
  avatar: "user",
  profile: "user",
  account: "user",
  cart: "shopping-cart",
  bag: "shopping-bag",
  chart: "bar-chart-3",
  "bar-chart": "bar-chart-3",
  graph: "line-chart",
  spinner: "loader-2",
  loader: "loader-2",
  checkmark: "check",
  "check-circle": "check-circle-2",
  warning: "alert-triangle",
  error: "alert-circle",
  bolt: "zap",
  lightning: "zap",
  gear: "settings",
  cog: "settings",
  sliders: "sliders-horizontal",
  "magnifying-glass": "search",
  find: "search",
  edit: "edit-3",
  trash: "trash-2",
  delete: "trash-2",
  share: "share-2",
  refresh: "refresh-cw",
  sync: "refresh-cw",
  dashboard: "layout-dashboard",
  grid: "grid-2x2",
  building: "building-2",
  wand: "wand-2",
  volume: "volume-2",
  notification: "bell",
  notifications: "bell",
  chat: "message-square",
  comment: "message-circle",
  email: "mail",
  envelope: "mail",
  location: "map-pin",
  logout: "log-out",
  login: "log-in",
};

export const LUCIDE_ICON_NODES: Record<string, SvgPrimitiveElement[]> = {
  "activity": [
    {
      "tag": "path",
      "attrs": {
        "d": "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"
      }
    }
  ],
  "alert-circle": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "8",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12.01",
        "y1": "16",
        "y2": "16"
      }
    }
  ],
  "alert-triangle": [
    {
      "tag": "path",
      "attrs": {
        "d": "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 9v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 17h.01"
      }
    }
  ],
  "align-center": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 5H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 12H7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 19H5"
      }
    }
  ],
  "align-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 5H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 12H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 19H3"
      }
    }
  ],
  "align-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 5H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12H9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 19H7"
      }
    }
  ],
  "archive": [
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "5",
        "x": "2",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M10 12h4"
      }
    }
  ],
  "arrow-down": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 5v14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19 12-7 7-7-7"
      }
    }
  ],
  "arrow-down-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "m7 7 10 10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 7v10H7"
      }
    }
  ],
  "arrow-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "m12 19-7-7 7-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 12H5"
      }
    }
  ],
  "arrow-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m12 5 7 7-7 7"
      }
    }
  ],
  "arrow-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "m5 12 7-7 7 7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 19V5"
      }
    }
  ],
  "arrow-up-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "M7 7h10v10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 17 17 7"
      }
    }
  ],
  "at-sign": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"
      }
    }
  ],
  "award": [
    {
      "tag": "path",
      "attrs": {
        "d": "m15.477 12.89 1.515 8.526a.5.5 0 0 1-.81.47l-3.58-2.687a1 1 0 0 0-1.197 0l-3.586 2.686a.5.5 0 0 1-.81-.469l1.514-8.526"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "8",
        "r": "6"
      }
    }
  ],
  "bar-chart-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 21v-6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 21V3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 21V9"
      }
    }
  ],
  "bar-chart-3": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 3v16a2 2 0 0 0 2 2h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M18 17V9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M13 17V5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 17v-3"
      }
    }
  ],
  "bell": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10.268 21a2 2 0 0 0 3.464 0"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"
      }
    }
  ],
  "bookmark": [
    {
      "tag": "path",
      "attrs": {
        "d": "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z"
      }
    }
  ],
  "box": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m3.3 7 8.7 5 8.7-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 22V12"
      }
    }
  ],
  "briefcase": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "14",
        "x": "2",
        "y": "6",
        "rx": "2"
      }
    }
  ],
  "building-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 12h4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M10 8h4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 21v-3a2 2 0 0 0-4 0v3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"
      }
    }
  ],
  "calendar": [
    {
      "tag": "path",
      "attrs": {
        "d": "M8 2v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 2v4"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "4",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 10h18"
      }
    }
  ],
  "camera": [
    {
      "tag": "path",
      "attrs": {
        "d": "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "13",
        "r": "3"
      }
    }
  ],
  "check": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 6 9 17l-5-5"
      }
    }
  ],
  "check-circle-2": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 12 2 2 4-4"
      }
    }
  ],
  "chevron-down": [
    {
      "tag": "path",
      "attrs": {
        "d": "m6 9 6 6 6-6"
      }
    }
  ],
  "chevron-left": [
    {
      "tag": "path",
      "attrs": {
        "d": "m15 18-6-6 6-6"
      }
    }
  ],
  "chevron-right": [
    {
      "tag": "path",
      "attrs": {
        "d": "m9 18 6-6-6-6"
      }
    }
  ],
  "chevron-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "m18 15-6-6-6 6"
      }
    }
  ],
  "chevrons-up-down": [
    {
      "tag": "path",
      "attrs": {
        "d": "m7 15 5 5 5-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m7 9 5-5 5 5"
      }
    }
  ],
  "circle": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    }
  ],
  "clock": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 6v6l4 2"
      }
    }
  ],
  "cloud": [
    {
      "tag": "path",
      "attrs": {
        "d": "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"
      }
    }
  ],
  "code": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 18 6-6-6-6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m8 6-6 6 6 6"
      }
    }
  ],
  "code-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "m18 16 4-4-4-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m6 8-4 4 4 4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m14.5 4-5 16"
      }
    }
  ],
  "columns-2": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v18"
      }
    }
  ],
  "command": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"
      }
    }
  ],
  "compass": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"
      }
    }
  ],
  "copy": [
    {
      "tag": "rect",
      "attrs": {
        "width": "14",
        "height": "14",
        "x": "8",
        "y": "8",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"
      }
    }
  ],
  "cpu": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 20v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 2v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 20v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 2v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 17h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 7h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 12h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 17h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 7h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 20v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 2v2"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "4",
        "y": "4",
        "width": "16",
        "height": "16",
        "rx": "2"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "8",
        "y": "8",
        "width": "8",
        "height": "8",
        "rx": "1"
      }
    }
  ],
  "credit-card": [
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "14",
        "x": "2",
        "y": "5",
        "rx": "2"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "2",
        "x2": "22",
        "y1": "10",
        "y2": "10"
      }
    }
  ],
  "database": [
    {
      "tag": "ellipse",
      "attrs": {
        "cx": "12",
        "cy": "5",
        "rx": "9",
        "ry": "3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 5V19A9 3 0 0 0 21 19V5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12A9 3 0 0 0 21 12"
      }
    }
  ],
  "download": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 15V3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m7 10 5 5 5-5"
      }
    }
  ],
  "edit-3": [
    {
      "tag": "path",
      "attrs": {
        "d": "M13 21h8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
      }
    }
  ],
  "external-link": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 3h6v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M10 14 21 3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"
      }
    }
  ],
  "eye": [
    {
      "tag": "path",
      "attrs": {
        "d": "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "3"
      }
    }
  ],
  "eye-off": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14.084 14.158a3 3 0 0 1-4.242-4.242"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m2 2 20 20"
      }
    }
  ],
  "file": [
    {
      "tag": "path",
      "attrs": {
        "d": "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 2v5a1 1 0 0 0 1 1h5"
      }
    }
  ],
  "file-text": [
    {
      "tag": "path",
      "attrs": {
        "d": "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 2v5a1 1 0 0 0 1 1h5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M10 9H8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 13H8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 17H8"
      }
    }
  ],
  "filter": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"
      }
    }
  ],
  "flag": [
    {
      "tag": "path",
      "attrs": {
        "d": "M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"
      }
    }
  ],
  "flame": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4"
      }
    }
  ],
  "folder": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
      }
    }
  ],
  "gift": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 7v14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 11v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7.5 7a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5 1 1 0 0 1 0 5"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "3",
        "y": "7",
        "width": "18",
        "height": "4",
        "rx": "1"
      }
    }
  ],
  "git-branch": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 6a9 9 0 0 0-9 9V3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "18",
        "cy": "6",
        "r": "3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6",
        "cy": "18",
        "r": "3"
      }
    }
  ],
  "git-commit-horizontal": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "3"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "3",
        "x2": "9",
        "y1": "12",
        "y2": "12"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "15",
        "x2": "21",
        "y1": "12",
        "y2": "12"
      }
    }
  ],
  "git-pull-request": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "18",
        "cy": "18",
        "r": "3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6",
        "cy": "6",
        "r": "3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M13 6h3a2 2 0 0 1 2 2v7"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "6",
        "x2": "6",
        "y1": "9",
        "y2": "21"
      }
    }
  ],
  "globe": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12h20"
      }
    }
  ],
  "grid-2x2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12h18"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "3",
        "y": "3",
        "width": "18",
        "height": "18",
        "rx": "2"
      }
    }
  ],
  "hash": [
    {
      "tag": "line",
      "attrs": {
        "x1": "4",
        "x2": "20",
        "y1": "9",
        "y2": "9"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "4",
        "x2": "20",
        "y1": "15",
        "y2": "15"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "10",
        "x2": "8",
        "y1": "3",
        "y2": "21"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "16",
        "x2": "14",
        "y1": "3",
        "y2": "21"
      }
    }
  ],
  "headphones": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"
      }
    }
  ],
  "heart": [
    {
      "tag": "path",
      "attrs": {
        "d": "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"
      }
    }
  ],
  "help-circle": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 17h.01"
      }
    }
  ],
  "home": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
      }
    }
  ],
  "image": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "9",
        "r": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"
      }
    }
  ],
  "inbox": [
    {
      "tag": "polyline",
      "attrs": {
        "points": "22 12 16 12 14 15 10 15 8 12 2 12"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"
      }
    }
  ],
  "info": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 16v-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 8h.01"
      }
    }
  ],
  "key": [
    {
      "tag": "path",
      "attrs": {
        "d": "m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21 2-9.6 9.6"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "7.5",
        "cy": "15.5",
        "r": "5.5"
      }
    }
  ],
  "layers": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"
      }
    }
  ],
  "layout-dashboard": [
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "9",
        "x": "3",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "5",
        "x": "14",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "9",
        "x": "14",
        "y": "12",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "5",
        "x": "3",
        "y": "16",
        "rx": "1"
      }
    }
  ],
  "layout-grid": [
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "7",
        "x": "3",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "7",
        "x": "14",
        "y": "3",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "7",
        "x": "14",
        "y": "14",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "7",
        "height": "7",
        "x": "3",
        "y": "14",
        "rx": "1"
      }
    }
  ],
  "life-buoy": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m4.93 4.93 4.24 4.24"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m14.83 9.17 4.24-4.24"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m14.83 14.83 4.24 4.24"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9.17 14.83-4.24 4.24"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "4"
      }
    }
  ],
  "line-chart": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 3v16a2 2 0 0 0 2 2h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19 9-5 5-4-4-3 3"
      }
    }
  ],
  "link": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
      }
    }
  ],
  "link-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M9 17H7A5 5 0 0 1 7 7h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 7h2a5 5 0 1 1 0 10h-2"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "8",
        "x2": "16",
        "y1": "12",
        "y2": "12"
      }
    }
  ],
  "list": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 5h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 19h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 5h13"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 12h13"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 19h13"
      }
    }
  ],
  "loader-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12a9 9 0 1 1-6.219-8.56"
      }
    }
  ],
  "lock": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "11",
        "x": "3",
        "y": "11",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 11V7a5 5 0 0 1 10 0v4"
      }
    }
  ],
  "log-in": [
    {
      "tag": "path",
      "attrs": {
        "d": "m10 17 5-5-5-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 12H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"
      }
    }
  ],
  "log-out": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 17 5-5-5-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12H9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"
      }
    }
  ],
  "mail": [
    {
      "tag": "path",
      "attrs": {
        "d": "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "2",
        "y": "4",
        "width": "20",
        "height": "16",
        "rx": "2"
      }
    }
  ],
  "map": [
    {
      "tag": "path",
      "attrs": {
        "d": "M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 5.764v15"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 3.236v15"
      }
    }
  ],
  "map-pin": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "10",
        "r": "3"
      }
    }
  ],
  "maximize-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 3h6v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21 3-7 7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m3 21 7-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 21H3v-6"
      }
    }
  ],
  "menu": [
    {
      "tag": "path",
      "attrs": {
        "d": "M4 5h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 12h16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 19h16"
      }
    }
  ],
  "message-circle": [
    {
      "tag": "path",
      "attrs": {
        "d": "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"
      }
    }
  ],
  "message-square": [
    {
      "tag": "path",
      "attrs": {
        "d": "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"
      }
    }
  ],
  "mic": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 19v3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 10v2a7 7 0 0 1-14 0v-2"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "9",
        "y": "2",
        "width": "6",
        "height": "13",
        "rx": "3"
      }
    }
  ],
  "minimize-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "m14 10 7-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 10h-6V4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m3 21 7-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4 14h6v6"
      }
    }
  ],
  "minus": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    }
  ],
  "monitor": [
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "14",
        "x": "2",
        "y": "3",
        "rx": "2"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "8",
        "x2": "16",
        "y1": "21",
        "y2": "21"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "12",
        "x2": "12",
        "y1": "17",
        "y2": "21"
      }
    }
  ],
  "moon": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"
      }
    }
  ],
  "more-horizontal": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "19",
        "cy": "12",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "5",
        "cy": "12",
        "r": "1"
      }
    }
  ],
  "more-vertical": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "5",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "19",
        "r": "1"
      }
    }
  ],
  "move": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 2v20"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m15 19-3 3-3-3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19 9 3 3-3 3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12h20"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m5 9-3 3 3 3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 5 3-3 3 3"
      }
    }
  ],
  "music": [
    {
      "tag": "path",
      "attrs": {
        "d": "M9 18V5l12-2v13"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6",
        "cy": "18",
        "r": "3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "18",
        "cy": "16",
        "r": "3"
      }
    }
  ],
  "navigation": [
    {
      "tag": "polygon",
      "attrs": {
        "points": "3 11 22 2 13 21 11 13 3 11"
      }
    }
  ],
  "package": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 22V12"
      }
    },
    {
      "tag": "polyline",
      "attrs": {
        "points": "3.29 7 12 12 20.71 7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m7.5 4.27 9 5.15"
      }
    }
  ],
  "palette": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "13.5",
        "cy": "6.5",
        "r": ".5",
        "fill": "currentColor"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "17.5",
        "cy": "10.5",
        "r": ".5",
        "fill": "currentColor"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6.5",
        "cy": "12.5",
        "r": ".5",
        "fill": "currentColor"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "8.5",
        "cy": "7.5",
        "r": ".5",
        "fill": "currentColor"
      }
    }
  ],
  "paperclip": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"
      }
    }
  ],
  "pause": [
    {
      "tag": "rect",
      "attrs": {
        "x": "14",
        "y": "3",
        "width": "5",
        "height": "18",
        "rx": "1"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "5",
        "y": "3",
        "width": "5",
        "height": "18",
        "rx": "1"
      }
    }
  ],
  "pencil": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m15 5 4 4"
      }
    }
  ],
  "percent": [
    {
      "tag": "line",
      "attrs": {
        "x1": "19",
        "x2": "5",
        "y1": "5",
        "y2": "19"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6.5",
        "cy": "6.5",
        "r": "2.5"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "17.5",
        "cy": "17.5",
        "r": "2.5"
      }
    }
  ],
  "phone": [
    {
      "tag": "path",
      "attrs": {
        "d": "M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"
      }
    }
  ],
  "pie-chart": [
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12c.552 0 1.005-.449.95-.998a10 10 0 0 0-8.953-8.951c-.55-.055-.998.398-.998.95v8a1 1 0 0 0 1 1z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21.21 15.89A10 10 0 1 1 8 2.83"
      }
    }
  ],
  "pin": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 17v5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
      }
    }
  ],
  "play": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"
      }
    }
  ],
  "plus": [
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12h14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 5v14"
      }
    }
  ],
  "plus-circle": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 12h8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 8v8"
      }
    }
  ],
  "power": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 2v10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M18.4 6.6a9 9 0 1 1-12.77.04"
      }
    }
  ],
  "printer": [
    {
      "tag": "path",
      "attrs": {
        "d": "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "6",
        "y": "14",
        "width": "12",
        "height": "8",
        "rx": "1"
      }
    }
  ],
  "radio": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16.247 7.761a6 6 0 0 1 0 8.478"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19.075 4.933a10 10 0 0 1 0 14.134"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4.925 19.067a10 10 0 0 1 0-14.134"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7.753 16.239a6 6 0 0 1 0-8.478"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "2"
      }
    }
  ],
  "refresh-cw": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 3v5h-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 16H3v5"
      }
    }
  ],
  "repeat": [
    {
      "tag": "path",
      "attrs": {
        "d": "m17 2 4 4-4 4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 11v-1a4 4 0 0 1 4-4h14"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m7 22-4-4 4-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 13v1a4 4 0 0 1-4 4H3"
      }
    }
  ],
  "rocket": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 12a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.4 22.4 0 0 1-4 2z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 12H4s.55-3.03 2-4c1.62-1.08 5 .05 5 .05"
      }
    }
  ],
  "rotate-ccw": [
    {
      "tag": "path",
      "attrs": {
        "d": "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 3v5h5"
      }
    }
  ],
  "save": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 3v4a1 1 0 0 0 1 1h7"
      }
    }
  ],
  "scale": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19 8 3 8a5 5 0 0 1-6 0zV7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 7h1a17 17 0 0 0 8-2 17 17 0 0 0 8 2h1"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m5 8 3 8a5 5 0 0 1-6 0zV7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 21h10"
      }
    }
  ],
  "search": [
    {
      "tag": "path",
      "attrs": {
        "d": "m21 21-4.34-4.34"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "11",
        "cy": "11",
        "r": "8"
      }
    }
  ],
  "send": [
    {
      "tag": "path",
      "attrs": {
        "d": "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m21.854 2.147-10.94 10.939"
      }
    }
  ],
  "server": [
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "8",
        "x": "2",
        "y": "2",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "20",
        "height": "8",
        "x": "2",
        "y": "14",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "6",
        "x2": "6.01",
        "y1": "6",
        "y2": "6"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "6",
        "x2": "6.01",
        "y1": "18",
        "y2": "18"
      }
    }
  ],
  "settings": [
    {
      "tag": "path",
      "attrs": {
        "d": "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "3"
      }
    }
  ],
  "share-2": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "18",
        "cy": "5",
        "r": "3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "6",
        "cy": "12",
        "r": "3"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "18",
        "cy": "19",
        "r": "3"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "8.59",
        "x2": "15.42",
        "y1": "13.51",
        "y2": "17.49"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "15.41",
        "x2": "8.59",
        "y1": "6.51",
        "y2": "10.49"
      }
    }
  ],
  "shield": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
      }
    }
  ],
  "shield-check": [
    {
      "tag": "path",
      "attrs": {
        "d": "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 12 2 2 4-4"
      }
    }
  ],
  "shopping-bag": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 10a4 4 0 0 1-8 0"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3.103 6.034h17.794"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z"
      }
    }
  ],
  "shopping-cart": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "8",
        "cy": "21",
        "r": "1"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "19",
        "cy": "21",
        "r": "1"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"
      }
    }
  ],
  "sidebar": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M9 3v18"
      }
    }
  ],
  "sliders-horizontal": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 5H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 19H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 3v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 17v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 12h-9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 19h-5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 5h-7"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 10v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 12H3"
      }
    }
  ],
  "smartphone": [
    {
      "tag": "rect",
      "attrs": {
        "width": "14",
        "height": "20",
        "x": "5",
        "y": "2",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 18h.01"
      }
    }
  ],
  "sparkles": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 2v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M22 4h-4"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "4",
        "cy": "20",
        "r": "2"
      }
    }
  ],
  "square": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2"
      }
    }
  ],
  "star": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"
      }
    }
  ],
  "sun": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 2v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M12 20v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m4.93 4.93 1.41 1.41"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m17.66 17.66 1.41 1.41"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 12h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M20 12h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m6.34 17.66-1.41 1.41"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m19.07 4.93-1.41 1.41"
      }
    }
  ],
  "table": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v18"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "18",
        "x": "3",
        "y": "3",
        "rx": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 9h18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 15h18"
      }
    }
  ],
  "tag": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "7.5",
        "cy": "7.5",
        "r": ".5",
        "fill": "currentColor"
      }
    }
  ],
  "target": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "6"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "2"
      }
    }
  ],
  "terminal": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 19h8"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m4 17 6-6-6-6"
      }
    }
  ],
  "thumbs-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 10v12"
      }
    }
  ],
  "trash-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M10 11v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M14 11v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 6h18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
      }
    }
  ],
  "trending-down": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 17h6v-6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m22 17-8.5-8.5-5 5L2 7"
      }
    }
  ],
  "trending-up": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 7h6v6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m22 7-8.5 8.5-5-5L2 17"
      }
    }
  ],
  "truck": [
    {
      "tag": "path",
      "attrs": {
        "d": "M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M15 18H9"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "17",
        "cy": "18",
        "r": "2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "7",
        "cy": "18",
        "r": "2"
      }
    }
  ],
  "unlock": [
    {
      "tag": "rect",
      "attrs": {
        "width": "18",
        "height": "11",
        "x": "3",
        "y": "11",
        "rx": "2",
        "ry": "2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 11V7a5 5 0 0 1 9.9-1"
      }
    }
  ],
  "upload": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 3v12"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m17 8-5-5-5 5"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"
      }
    }
  ],
  "user": [
    {
      "tag": "path",
      "attrs": {
        "d": "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "7",
        "r": "4"
      }
    }
  ],
  "user-check": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 11 2 2 4-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "7",
        "r": "4"
      }
    }
  ],
  "user-plus": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "7",
        "r": "4"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "19",
        "x2": "19",
        "y1": "8",
        "y2": "14"
      }
    },
    {
      "tag": "line",
      "attrs": {
        "x1": "22",
        "x2": "16",
        "y1": "11",
        "y2": "11"
      }
    }
  ],
  "users": [
    {
      "tag": "path",
      "attrs": {
        "d": "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 3.128a4 4 0 0 1 0 7.744"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M22 21v-2a4 4 0 0 0-3-3.87"
      }
    },
    {
      "tag": "circle",
      "attrs": {
        "cx": "9",
        "cy": "7",
        "r": "4"
      }
    }
  ],
  "video": [
    {
      "tag": "path",
      "attrs": {
        "d": "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"
      }
    },
    {
      "tag": "rect",
      "attrs": {
        "x": "2",
        "y": "6",
        "width": "14",
        "height": "12",
        "rx": "2"
      }
    }
  ],
  "volume-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M16 9a5 5 0 0 1 0 6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19.364 18.364a9 9 0 0 0 0-12.728"
      }
    }
  ],
  "wallet": [
    {
      "tag": "path",
      "attrs": {
        "d": "M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"
      }
    }
  ],
  "wand-2": [
    {
      "tag": "path",
      "attrs": {
        "d": "m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m14 7 3 3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M5 6v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M19 14v4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M10 2v2"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M7 8H3"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M21 16h-4"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M11 3H9"
      }
    }
  ],
  "wifi": [
    {
      "tag": "path",
      "attrs": {
        "d": "M12 20h.01"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M2 8.82a15 15 0 0 1 20 0"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M5 12.859a10 10 0 0 1 14 0"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "M8.5 16.429a5 5 0 0 1 7 0"
      }
    }
  ],
  "wrench": [
    {
      "tag": "path",
      "attrs": {
        "d": "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"
      }
    }
  ],
  "x": [
    {
      "tag": "path",
      "attrs": {
        "d": "M18 6 6 18"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m6 6 12 12"
      }
    }
  ],
  "x-circle": [
    {
      "tag": "circle",
      "attrs": {
        "cx": "12",
        "cy": "12",
        "r": "10"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m15 9-6 6"
      }
    },
    {
      "tag": "path",
      "attrs": {
        "d": "m9 9 6 6"
      }
    }
  ],
  "zap": [
    {
      "tag": "path",
      "attrs": {
        "d": "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"
      }
    }
  ]
};

/** Canonical registry name for `raw` (aliases resolved), or null when it is not in the registry. */
export function resolveIconName(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:lucide:|icon:)/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "");
  if (!cleaned) return null;
  const aliased = ICON_ALIASES[cleaned] ?? cleaned;
  return LUCIDE_ICON_NODES[aliased] ? aliased : null;
}

export function normalizeIconName(raw?: string | null): string {
  return resolveIconName(raw) ?? "circle";
}

export function iconNameToPascal(canonicalName: string): string {
  return canonicalName
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export function resolveIcon(raw?: string | null): {
  canonicalName: string;
  pascalName: string;
  elements: SvgPrimitiveElement[];
} {
  const canonicalName = normalizeIconName(raw);
  return {
    canonicalName,
    pascalName: iconNameToPascal(canonicalName),
    elements: LUCIDE_ICON_NODES[canonicalName] ?? LUCIDE_ICON_NODES.circle!,
  };
}

export function listIconNames(): string[] {
  return Object.keys(LUCIDE_ICON_NODES);
}
