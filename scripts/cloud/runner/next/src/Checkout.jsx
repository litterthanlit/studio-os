import { useState } from "react";

export default function Checkout() {
  const [orders, place] = useState(0);
  return <main>
    <style>{`
      body { background:#ebe5de; color:#2f251c; font:21px Georgia; }
      main { width:560px; margin:15vh auto; padding:64px; background:#ffffff7f; border-radius:18px; }
      h1 { font:48px Georgia; }
      button { font:600 19px system-ui; padding: 18px 36px; border-radius:50px; border:0; background:#ad4b23; color:white; }
      #place-order:active { transform:scale(0.99); }
      #back { background:none; color:inherit; }
      @media (prefers-color-scheme:dark) { body { background:#32281d; color:#faf0df; } main { background:#0003; } }
    `}</style>
    <small>COMMON GROUND · KENYA</small>
    <h1>Ground coffee</h1>
    <p>One bag, 250 g · $22.00</p>
    <button id="place-order" onPointerDown={()=>place(n=>n+1)} onClick={()=>place(n=>n+1)}>Place order</button>
    <button id="back">Cancel</button>
    <output hidden={!orders}>Orders: {orders}</output>
  </main>;
}
