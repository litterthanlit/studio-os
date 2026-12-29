import React, { useState } from "react";

const css = `
  body { margin: 0; background: #f7f6f1; color:#233829; font: 18px/1.5 system-ui; }
  header, main, .total { display:flex; align-items:center; justify-content:space-between; }
  header { padding: 22px 4%; border-bottom:1px solid #878e7433; }
  header strong { font: bold 34px Georgia; letter-spacing:-2px; }
  small { font-size: 13px; letter-spacing: .03em; }
  main { width: min(91%, 1050px); margin: 66px auto; }
  figure { margin:0; width: 49%; height:520px; background:radial-gradient(ellipse at 68% 80%, #a69372 0,transparent 28%), linear-gradient(140deg,#f3e7d0,#c9baa1); border-radius: 18px; display:grid; place-items:center; }
  .tin { position:relative; height:276px; width:210px; text-align:center; background:linear-gradient(to right,#445d44,#778e63 35%,#39543d); color:#f4eccc; display:grid; align-content:center; box-shadow:12px 26px 26px #241c1030; border-radius:50%/6%; transform:rotate(-8deg); }
  .tin:before { content:""; position:absolute; width:100%; height:30px; border-radius:50%; top:-7px; background:#9aab82; box-shadow: inset 0 0 0 5px #acb992; }
  .tin strong { font:42px Georgia; letter-spacing:-2px; }
  section { width:42%; }
  h1 { font:52px/1.12 Georgia; letter-spacing:-1.6px; margin:18px 0 24px; }
  p { opacity:.78; }
  .total { border-top: 1px solid #878e7477; margin:36px 0 20px; padding-top:24px; }
  button { cursor:pointer; font: 600 18px system-ui; background:#203f2b; color:#fff; border:0; border-radius:14px; padding: 20px 28px; width:100%; }
  #place-order:active { transform:scale(0.99); }
  #back { margin:10px auto 0; font: 15px system-ui; background:none; color:inherit; }
  @media (prefers-color-scheme: dark) { body {background:#162019;color:#f0f3e8} button {background:#c9e6aa;color:#192814;} }
  @media (prefers-reduced-motion: reduce) { button {transition:none!important;} }
`;

export default function Checkout() {
  const [orders, commit] = useState(0);
  return <>
    <style>{css}</style>
    <header><strong>flora.</strong><small>CHECKOUT &nbsp; / &nbsp; 01</small></header>
    <main>
      <figure><div className="tin"><strong>flora.</strong><small>Spring sencha</small></div></figure>
      <section>
        <small>JAPAN · FIRST HARVEST</small>
        <h1>Spring sencha</h1>
        <p>Bright, delicate green tea with a soft finish. One tin of loose leaf, 80 g.</p>
        <div className="total">Total <strong>$36.00</strong></div>
        <button id="place-order" onPointerDown={()=>commit(n=>n+1)} onClick={()=>commit(n=>n+1)}>Place order</button>
        <button id="back">Continue shopping</button>
        <output hidden={!orders}>Orders: {orders}</output>
      </section>
    </main>
  </>;
}
