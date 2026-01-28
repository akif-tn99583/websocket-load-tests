import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';
import http from 'k6/http';

// Spike test specific metrics
const spikeConnectionErrors = new Counter('spike_connection_errors');
const spikeConnectionSuccess = new Rate('spike_connection_success_rate');
const spikeRecoveryTime = new Trend('spike_recovery_time');
const connectionEstablishmentTime = new Trend('connection_establishment_time');

export const options = {
  // Spike testing - sudden bursts of traffic
  stages: [
    // Normal baseline
    { duration: '2m', target: 50 },     // Baseline load
    { duration: '30s', target: 50 },    // Steady state
    
    // First spike
    { duration: '10s', target: 500 },   // Rapid spike to 500
    { duration: '1m', target: 500 },    // Hold spike
    { duration: '30s', target: 50 },    // Drop back to baseline
    
    // Recovery period
    { duration: '2m', target: 50 },     // Steady baseline
    
    // Second, larger spike
    { duration: '5s', target: 1000 },   // Extreme spike to 1000
    { duration: '30s', target: 1000 },  // Hold extreme load
    { duration: '1m', target: 100 },    // Gradual recovery
    { duration: '1m', target: 0 },      // Complete shutdown
  ],
  thresholds: {
    'spike_connection_success_rate': ['rate>0.70'],     // 70% success during spikes
    'spike_connection_errors': ['count<200'],           // Allow more errors during spikes
    'connection_establishment_time': ['p(90)<10000'],   // 90% connections within 10s
  },
};

// Track server recovery between spikes
let lastSpikeEndTime = 0;
let serverRecovering = false;

export function checkServerRecovery() {
  if (serverRecovering && Date.now() - lastSpikeEndTime > 30000) { // 30s recovery window
    try {
      const response = http.get('http://localhost:8080/ws-health', { timeout: '5s' });
      if (response.status === 200) {
        const recoveryTime = Date.now() - lastSpikeEndTime;
        spikeRecoveryTime.add(recoveryTime);
        serverRecovering = false;
        console.log(`Server recovered after ${recoveryTime}ms`);
      }
    } catch (error) {
      // Server still recovering
    }
  }
}

export default function () {
  const userId = `SpikeUser_${__VU}_${Date.now()}`;
  const url = 'ws://localhost:8080/ws';
  const currentStage = __ENV.K6_STAGE || 'unknown';
  
  // Check server recovery status
  if (Math.random() < 0.02) { // 2% of requests
    checkServerRecovery();
  }
  
  const connectionStartTime = Date.now();
  
  const res = ws.connect(url, {
    tags: { 
      test_type: 'spike_test',
      stage: currentStage
    },
    timeout: '15s' // Reasonable timeout during spikes
  }, function (socket) {
    
    const connectionTime = Date.now() - connectionStartTime;
    connectionEstablishmentTime.add(connectionTime);
    
    let connected = false;
    let messageCount = 0;
    let errorOccurred = false;
    
    socket.on('open', function () {
      connected = true;
      spikeConnectionSuccess.add(1);
      
      // Quick user join
      try {
        socket.send(JSON.stringify({
          destination: '/app/addUser',
          body: userId
        }));
      } catch (error) {
        errorOccurred = true;
        spikeConnectionErrors.add(1);
      }
    });
    
    socket.on('message', function (message) {
      // Just count messages, don't process heavily during spike
    });
    
    socket.on('error', function (error) {
      errorOccurred = true;
      spikeConnectionErrors.add(1);
      console.log(`Spike test error for ${userId}: ${error}`);
    });
    
    socket.on('close', function (code, reason) {
      if (code !== 1000 && code !== 1001) { // Not normal/going away
        console.log(`Abnormal close for ${userId}: ${code} - ${reason}`);
      }
    });
    
    // Wait for connection
    sleep(1);
    
    if (!connected) {
      spikeConnectionSuccess.add(0);
      return;
    }
    
    // During spike test, send fewer but more critical messages
    const sessionDuration = 10 + Math.random() * 20; // 10-30 seconds
    const endTime = Date.now() + (sessionDuration * 1000);
    
    while (Date.now() < endTime && !errorOccurred) {
      // Longer pauses during spike to reduce server load per connection
      sleep(2 + Math.random() * 3);
      
      const message = `Spike message ${++messageCount} from ${userId}`;
      
      try {
        socket.send(JSON.stringify({
          destination: '/app/sendMessage',
          body: message
        }));
        
      } catch (error) {
        errorOccurred = true;
        spikeConnectionErrors.add(1);
        break;
      }
    }
    
    // Track spike end for recovery monitoring
    if (__VU > 500) { // During high load
      lastSpikeEndTime = Date.now();
      serverRecovering = true;
    }
    
    // Attempt graceful close
    try {
      socket.close();
    } catch (error) {
      // Ignore close errors during spike
    }
  });
  
  // Validate connection
  const connectionEstablished = res && res.status === 101;
  
  check(res, {
    'Spike test connection successful': () => connectionEstablished,
    'Connection established quickly': () => {
      const connectionTime = Date.now() - connectionStartTime;
      return connectionTime < 15000; // 15 seconds max during spike
    },
  });
  
  if (!connectionEstablished) {
    spikeConnectionSuccess.add(0);
    spikeConnectionErrors.add(1);
  }
  
  // Small delay to prevent overwhelming the server during spike
  if (__VU > 300) {
    sleep(0.1 + Math.random() * 0.5);
  }
}