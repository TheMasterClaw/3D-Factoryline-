"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AuthButton } from "./AuthButton";

const LINKS = [
  { href: "/", label: "Board" },
  { href: "/gallery", label: "Gallery" },
  { href: "/bench", label: "Fit bench" },
  { href: "/setup", label: "Setup" },
];

export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="nav">
      <Link className="brand" href="/">3D Factoryline</Link>
      <nav className="nav-links">
        {LINKS.map((link) => {
          const active = link.href === "/" ? path === "/" : path.startsWith(link.href);
          return (
            <Link key={link.href} className={active ? "active" : ""} href={link.href}>
              {link.label}
            </Link>
          );
        })}
      </nav>
      <AuthButton />
    </header>
  );
}
