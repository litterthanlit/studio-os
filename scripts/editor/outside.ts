/** Something outside the frame for a component to reach over WebRTC, which no content policy covers. */
import { createSocket } from "node:dgram";

export async function listen() {
  const socket = createSocket("udp4");
  // A failed test should still end.
  socket.unref();
  let packets = 0;
  socket.on("message", () => { packets++; });
  await new Promise<void>(done => socket.bind(0, "127.0.0.1", done));
  return { port: socket.address().port, heard: () => packets, close: () => socket.close() };
}

export const callsOut = (port: number) =>
  `try{const p=new (window.RTCPeerConnection||window.webkitRTCPeerConnection)({iceServers:[{urls:"stun:127.0.0.1:${port}"}]});p.createDataChannel("x");p.createOffer().then(o=>p.setLocalDescription(o))}catch{}`;

/** Starts the page's own module again, alone, in a frame inside the page. */
export const CLONE =
  "if(document.title!=='inner'){const f=document.createElement('iframe');f.srcdoc='<title>inner</title><script type=module>'+document.querySelector('script[type=module]').textContent+'<'+'/script>';document.body.append(f)}";
