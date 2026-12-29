"use client";

import { useState } from "react";
import md5 from "crypto-js/md5";
import Image from "next/image";
import Link from "next/link";
import { Geist_Mono } from "next/font/google";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { title } from "@copy";
import { description } from "@/description";
import styles from "./HarvestCard.module.css";

const mono = Geist_Mono({ subsets: ["latin"] });

export function HarvestCard() {
  const [bags, setBags] = useState(0);
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams();
  return (
    <article className={styles.card}>
      <div className="tw-p-6 tw-grid tw-gap-3">
        <Image src="/leaf.svg" alt="Tea leaf" width={52} height={52} priority />
        <small className={mono.className}>SENCHA · 100 G</small>
        <h2 className={styles.title}>{title}</h2>
        <p>{description}</p>
        <button className="tw-rounded-lg tw-p-3 tw-bg-leaf tw-text-white" onClick={() => setBags(bags + 1)}>
          Add a bag ({bags})
        </button>
        <Link href="/tea" onClick={() => router.push("/tea")}>More tea</Link>
        <output hidden data-digest={md5("abc").toString()}>{path}{query.toString()}</output>
      </div>
    </article>
  );
}
