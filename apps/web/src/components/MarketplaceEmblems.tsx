import React from 'react';

export type MarketplaceChannelType = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON' | string;

interface ChannelMeta {
  short: string;
  label: string;
  bg: string;
  fg: string;
  border: string;
}

const CHANNEL_META: Record<string, ChannelMeta> = {
  TRENDYOL: {
    short: 'T',
    label: 'Trendyol',
    bg: '#f27a1a',
    fg: '#ffffff',
    border: '#ea580c',
  },
  HEPSIBURADA: {
    short: 'hb',
    label: 'Hepsiburada',
    bg: '#ff6000',
    fg: '#ffffff',
    border: '#e55400',
  },
  N11: {
    short: 'n11',
    label: 'n11',
    bg: '#5d3ebc',
    fg: '#ffffff',
    border: '#4c2fa6',
  },
  IDEFIX: {
    short: 'ix',
    label: 'İdefix',
    bg: '#0f172a',
    fg: '#ffffff',
    border: '#1e293b',
  },
  AMAZON: {
    short: 'a',
    label: 'Amazon',
    bg: '#232f3e',
    fg: '#ff9900',
    border: '#111827',
  },
};

export function getChannelMeta(channel: string): ChannelMeta {
  return (
    CHANNEL_META[channel.toUpperCase()] ?? {
      short: channel.slice(0, 2).toUpperCase(),
      label: channel,
      bg: '#334155',
      fg: '#ffffff',
      border: '#1e293b',
    }
  );
}

export function ChannelEmblem({
  channel,
  storeName,
  status,
  isEnabled,
  size = 'sm',
  onClick,
}: {
  channel: string;
  storeName?: string;
  status?: string;
  isEnabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  onClick?: () => void;
}) {
  const meta = getChannelMeta(channel);
  const isActive = Boolean(isEnabled && (status === 'ACTIVE' || status === 'PENDING_APPROVAL'));
  const statusText = isActive
    ? 'Satışa Açık'
    : status === 'PAUSED'
      ? 'Satışa Kapatıldı'
      : 'Taslak / Hazır';

  const dims =
    size === 'xs'
      ? { h: 20, px: 6, font: 10, icon: 14 }
      : size === 'md'
        ? { h: 28, px: 9, font: 12, icon: 20 }
        : { h: 24, px: 7, font: 11, icon: 16 };

  return (
    <span
      onClick={onClick}
      title={`${meta.label}${storeName ? ` (${storeName})` : ''} · ${statusText}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        height: dims.h,
        padding: `0 ${dims.px}px 0 3px`,
        borderRadius: 999,
        background: isActive ? '#ffffff' : '#f8fafc',
        border: `1.5px solid ${isActive ? meta.bg : '#cbd5e1'}`,
        boxShadow: isActive ? '0 1px 3px rgba(15, 23, 42, 0.08)' : 'none',
        fontSize: dims.font,
        fontWeight: 600,
        color: isActive ? '#0f172a' : '#64748b',
        opacity: isActive ? 1 : 0.72,
        cursor: onClick ? 'pointer' : 'default',
        userSelect: 'none',
        transition: 'transform 0.12s ease, box-shadow 0.12s ease',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: dims.icon,
          height: dims.icon,
          borderRadius: '50%',
          background: isActive ? meta.bg : '#94a3b8',
          color: isActive ? meta.fg : '#ffffff',
          fontSize: dims.font - 1,
          fontWeight: 800,
          letterSpacing: '-0.03em',
          lineHeight: 1,
        }}
      >
        {meta.short}
      </span>
      <span>{meta.label}</span>
    </span>
  );
}
