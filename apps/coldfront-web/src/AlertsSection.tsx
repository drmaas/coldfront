import { alertStartTime, formatAlertTime, type Alert } from "../lib/domain";

export function AlertsSection({ alerts }: { alerts: Alert[] }) {
  if (alerts.length === 0) {
    return <p className="alerts-empty">No active alerts</p>;
  }
  return (
    <ul className="alerts">
      {alerts.slice(0, 3).map((alert) => {
        const meta = [alert.severity, alert.urgency].filter(Boolean).join(" · ");
        const starts = alertStartTime(alert.onset, alert.headline);
        const ends = formatAlertTime(alert.ends);
        const sender = alert.senderName.trim();
        const footer = [
          starts ? `Starts ${starts}` : "",
          ends ? `Ends ${ends}` : "",
          sender ? `Issued by ${sender}` : "",
        ]
          .filter(Boolean)
          .join(" · ");
        const hasDetails = Boolean(alert.description || alert.instruction || footer);
        return (
          <li key={alert.id || alert.headline || alert.event}>
            <strong>{alert.event}</strong>
            {meta ? <span className="alert-meta">{meta}</span> : null}
            {alert.headline ? <span>{alert.headline}</span> : null}
            {hasDetails ? (
              <details className="alert-details">
                <summary>
                  Full details<span className="visually-hidden"> for {alert.event}</span>
                </summary>
                {alert.description ? <p className="alert-detail">{alert.description}</p> : null}
                {alert.instruction ? (
                  <p className="alert-detail alert-instruction">{alert.instruction}</p>
                ) : null}
                {footer ? <span className="alert-meta">{footer}</span> : null}
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
