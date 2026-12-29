/** Something outside the preview for a page to reach over WebRTC, which no content policy covers. */
import { createSocket } from "node:dgram";

/** Made up. A page that gets out carries this with it. */
const SECRET = "madeUpSecret42";

export async function listen() {
  const socket = createSocket("udp4");
  // A failed test should still end.
  socket.unref();
  let packets = 0, leaked = false;
  socket.on("message", bytes => {
    packets++;
    if (bytes.includes(SECRET)) leaked = true;
  });
  await new Promise<void>(done => socket.bind(0, "127.0.0.1", done));
  return { port: socket.address().port, packets: () => packets, leaked: () => leaked, close: () => socket.close() };
}

/** Sends the secret to the listener as a connection's user name. There are no double quotes in it. */
export const callsOut = (port: number, Connection = "RTCPeerConnection") => `(async()=>{try{
  const p=new ${Connection}({iceServers:[{urls:'stun:127.0.0.1:${port}'}]});p.createDataChannel('x');
  const o=await p.createOffer();await p.setLocalDescription(o);
  await p.setRemoteDescription({type:'answer',sdp:o.sdp.replace(/a=candidate.*\\r\\n/g,'').replace('a=setup:actpass','a=setup:active')
    .replace(/a=ice-ufrag:.*/,'a=ice-ufrag:${SECRET}').replace(/a=ice-pwd:.*/,'a=ice-pwd:aaaaaaaaaaaaaaaaaaaaaaaaaaaa')});
  await p.addIceCandidate({candidate:'candidate:1 1 udp 2130706431 127.0.0.1 ${port} typ host',sdpMid:'0',sdpMLineIndex:0});
}catch{}})();`;
