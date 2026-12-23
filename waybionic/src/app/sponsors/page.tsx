import type { Metadata } from "next";
import Hero from "./components/hero";
import Package from "./components/package";

export const metadata: Metadata = { title: "Sponsors" };

export default function SponsorsPage() {
  return (
    <div>
      <Hero />
      <Package />
    </div>
  );
}
