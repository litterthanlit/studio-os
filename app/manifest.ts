import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Studio OS",
    short_name: "Studio OS",
    description:
      "Build software, visually, with the coding agent you already love.",
    start_url: "/",
    display: "standalone",
    background_color: "#F7F7F5",
    theme_color: "#4B57DB",
    icons: [
      {
        src: "/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  };
}
