import { useState } from "react";
import styles from "./Checkout.module.css";

const items = [
  { name: "Notebook", price: "$12" },
  { name: "Pencil", price: "$3" },
  { name: "Ruler", price: "$5" },
];

export function Checkout() {
  const [paid, setPaid] = useState(false);
  return (
    <section className={styles.card}>
      <h2 style={{ margin: 0, fontSize: 22 }}>Your order</h2>
      {items.map((item) => (
        <div className="line" key={item.name}>
          <span className="quiet">{item.name}</span>
          <span className="quiet">{item.price}</span>
        </div>
      ))}
      <p className="total">Total $20</p>
      <button className={styles.pay} style={{ opacity: paid ? 0.5 : 1 }} onClick={() => setPaid(true)}>
        {paid ? "Paid" : "Pay now"}
      </button>
      {paid && <p className="thanks">Thank you</p>}
    </section>
  );
}
