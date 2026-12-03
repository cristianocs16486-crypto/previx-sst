
import type { Metadata } from "next";
import type { ReactNode } from "react";

const pageUrl = "https://previx-sst.vercel.app/gestao-sst";

export const metadata: Metadata = {
  title: {
    absolute: "Programa de Gestão de SST Online | PREVIX SST",
  },

  description:
    "Conheça o PREVIX, programa de gestão de SST online para organizar funcionários, EPIs, inspeções, exames, documentos e prazos em uma plataforma.",

  alternates: {
    canonical: pageUrl,
  },

  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },

  openGraph: {
    type: "website",
    locale: "pt_BR",
    url: pageUrl,
    siteName: "PREVIX SST",
    title: "Programa de Gestão de SST Online | PREVIX SST",
    description:
      "Programa de gestão de SST para organizar funcionários, EPIs, inspeções, exames, documentos e prazos. Conheça o PREVIX.",
  },

  twitter: {
    card: "summary_large_image",
    title: "Programa de Gestão de SST Online | PREVIX SST",
    description:
      "Conheça o PREVIX, software para organizar rotinas e informações de Segurança e Saúde no Trabalho.",
  },
};

export default function GestaoSSTLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <>{children}</>;
}
