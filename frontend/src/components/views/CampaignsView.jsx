import React from "react";

export default function CampaignsView({ onCreateCampaign }) {
  return (
    <div className="glass-panel">
      <div className="glass-panel-header">
        <div className="panel-title-group">
          <h3>Campaigns</h3>
          <p>Campaign history view loading in Task 6.</p>
        </div>
        <button type="button" className="btn-primary" onClick={onCreateCampaign}>
          New Campaign
        </button>
      </div>
    </div>
  );
}
