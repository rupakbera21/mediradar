"use client";
/* eslint-disable @next/next/no-img-element */

import React from "react";

interface BrandLogoProps {
  variant?: "full" | "icon";
  surface?: "light" | "dark" | "auto";
  className?: string;
  decorative?: boolean;
  height?: number;
}

/**
 * Shared MediRadar brand logo component using the supplied SVG masters.
 * Full variant preserves the 2080:640 (3.25:1) aspect ratio.
 * Icon variant preserves the 1:1 aspect ratio.
 */
export function BrandLogo({
  variant = "full",
  surface = "auto",
  className = "",
  decorative = false,
  height = 32,
}: BrandLogoProps) {
  const altText = decorative ? "" : "MediRadar";

  if (variant === "icon") {
    return (
      <img
        src="/brand/mediradar/MediRadar_Tab_Icon.svg"
        alt={altText}
        aria-hidden={decorative || undefined}
        width={height}
        height={height}
        style={{ width: height, height }}
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }

  const width = Math.round((height * 2080) / 640);

  if (surface === "light") {
    return (
      <img
        src="/brand/mediradar/MediRadar_Light_Mode.svg"
        alt={altText}
        aria-hidden={decorative || undefined}
        width={width}
        height={height}
        style={{ width, height }}
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }

  if (surface === "dark") {
    return (
      <img
        src="/brand/mediradar/MediRadar_Dark_Mode.svg"
        alt={altText}
        aria-hidden={decorative || undefined}
        width={width}
        height={height}
        style={{ width, height }}
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }

  // Auto surface: CSS dark-mode switching without hydration flash
  return (
    <span className={`inline-flex items-center shrink-0 ${className}`}>
      <img
        src="/brand/mediradar/MediRadar_Light_Mode.svg"
        alt={altText}
        aria-hidden={decorative || undefined}
        width={width}
        height={height}
        style={{ width, height }}
        className="block dark:hidden shrink-0 object-contain"
      />
      <img
        src="/brand/mediradar/MediRadar_Dark_Mode.svg"
        alt={altText}
        aria-hidden={decorative || undefined}
        width={width}
        height={height}
        style={{ width, height }}
        className="hidden dark:block shrink-0 object-contain"
      />
    </span>
  );
}
