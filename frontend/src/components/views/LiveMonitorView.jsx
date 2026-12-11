import React from "react";

export default function LiveMonitorView({ monitorId }) {
  return (
    <div className="glass-panel">
      <div className="panel-title-group">
        <h3>Live Monitor</h3>
        <p>{monitorId ? `Monitoring campaign ${monitorId}` : "Select a campaign to inspect."}</p>
      </div>
    </div>
  );
}
