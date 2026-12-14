import type { Metadata } from "next";
import { DemoApp } from "../../components/demo";

export const metadata: Metadata = {
  title: "Live demo",
  description: "Click through Uptime with sample data. Nothing to install and no account.",
};

export default function DemoPage() {
  return <DemoApp />;
}
