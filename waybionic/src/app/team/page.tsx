import type { Metadata } from "next";
import Hero from "./components/hero";

export const metadata: Metadata = { title: "Our Team" };

export default function TeamPage() {
  return (
    <>
      <Hero />
    </>
  );
}