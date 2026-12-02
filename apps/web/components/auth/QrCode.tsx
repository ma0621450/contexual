'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCode({ value }: { value: string }) {
  const [svg, setSvg] = useState('');

  useEffect(() => {
    let cancelled = false;
    void QRCode.toString(value, {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#111111', light: '#ffffff' },
    }).then((markup) => {
      if (!cancelled) setSvg(markup);
    });
    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <div className="mx-auto w-[196px] rounded-[6px] bg-white p-3">
      {svg ? (
        <div
          role="img"
          aria-label="Authenticator QR code"
          className="[&_svg]:h-auto [&_svg]:w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="h-[172px] w-full" aria-hidden />
      )}
    </div>
  );
}
