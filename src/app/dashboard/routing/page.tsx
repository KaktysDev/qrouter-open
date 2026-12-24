import { redirect } from "next/navigation";

// This tab was a diagram of what QRouter does. Old links land on the run screen.
export default function RoutingPage() {
  redirect("/dashboard/deploy");
}
