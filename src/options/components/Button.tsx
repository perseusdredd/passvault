import type { ButtonHTMLAttributes } from 'react';

export function Button({
  variant = 'default',
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' }) {
  return <button type="button" {...rest} className={`pv-btn pv-btn-${variant} ${className ?? ''}`.trim()} />;
}
