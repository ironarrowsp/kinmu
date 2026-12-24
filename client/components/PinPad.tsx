interface PinPadProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'クリア', '0', '削除'] as const;

export function PinPad({ value, onChange, label = '4桁PINコードを入力' }: PinPadProps) {
  const handleKey = (key: (typeof KEYS)[number]): void => {
    if (key === 'クリア') {
      onChange('');
      return;
    }
    if (key === '削除') {
      onChange(value.slice(0, -1));
      return;
    }
    if (value.length < 4) {
      onChange(`${value}${key}`);
    }
  };

  return (
    <div>
      <label className="hint" style={{ textAlign: 'center', marginBottom: '0.35rem' }}>
        {label}
      </label>
      <div className="pin-display" aria-label={`${value.length}桁入力済み`}>
        {[0, 1, 2, 3].map((index) => (
          <span
            key={index}
            className="pin-dot"
            data-filled={index < value.length ? 'true' : 'false'}
          />
        ))}
      </div>
      <input
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={4}
        value={value}
        aria-label={label}
        onChange={(event) => {
          const digits = event.target.value.replace(/\D/g, '').slice(0, 4);
          onChange(digits);
        }}
        className="visually-hidden"
      />
      <div className="pin-pad">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            className="pin-key"
            onClick={() => handleKey(key)}
          >
            {key}
          </button>
        ))}
      </div>
    </div>
  );
}
