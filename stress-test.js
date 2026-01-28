import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend, Rate, Gauge } from 'k6/metrics';
import http from 'k6/http';

// Comprehensive metrics for stress testing
const connectionErrors = new Counter('websocket_connection_errors_total');
const connectionTimeouts = new Counter('websocket_connection_timeouts');
const messageFailures = new Counter('websocket_message_failures');
const connectionSuccess = new Rate('websocket_connection_success_rate');
const connectionLatency = new Trend('websocket_connection_latency');
const memoryUsage = new Gauge('server_memory_usage_mb');
const serverActiveConnections = new Gauge('server_reported_active_connections');

export const options = {
  // Stress testing - push beyond normal limits
  stages: [
    { duration: '1m', target: 50 },    // Warm up
    { duration: '2m', target: 200 },   // Moderate load
    { duration: '3m', target: 500 },   // High load
    { duration: '5m', target: 800 },   // Stress level
    { duration: '3m', target: 1200 },  // Peak stress
    { duration: '2m', target: 800 },   // Slight relief
    { duration: '3m', target: 0 },     // Cool down
  ],
  thresholds: {
    'websocket_connection_success_rate': ['rate>0.80'], // 80% success rate under stress
    'websocket_connection_errors_total': ['count<100'], // Allow some errors under stress
    'websocket_connection_latency': ['p(95)<5000'],     // Connection within 5s
    'http_req_duration': ['p(95)<2000'],                // Health checks under 2s
  },
};

// Monitor server health more frequently during stress test
export function serverHealthMonitor() {
  try {
    const response = http.get('http://localhost:8080/ws-health', {
      timeout: '10s',
    });
    
    if (response.status === 200) {
      const healthData = JSON.parse(response.body);
      
      // Track server metrics
      if (healthData.activeConnections !== undefined) {
        serverActiveConnections.add(healthData.activeConnections);
      }
      
      if (healthData.jvmMemory && healthData.jvmMemory.used) {
        const memoryMB = Math.round(healthData.jvmMemory.used / (1024 * 1024));
        memoryUsage.add(memoryMB);
      }
      
      return true;
    }
  } catch (error) {
    console.log('Health check failed:', error);
  }
  return false;
}

export default function () {
  const userId = `StressUser_${__VU}_${Math.random().toString(36).substr(2, 5)}`;
  const url = 'ws://localhost:8080/ws';
  
  // Monitor server health on 5% of connections
  if (Math.random() < 0.05) {
    serverHealthMonitor();
  }
  
  const connectionStart = Date.now();
  
  const res = ws.connect(url, {
    tags: { test_type: 'stress_test' },
    timeout: '30s' // Longer timeout for stress conditions
  }, function (socket) {
    
    const connectionTime = Date.now() - connectionStart;
    connectionLatency.add(connectionTime);
    
    let isConnected = false;
    let messagesSent = 0;
    let messagesReceived = 0;
    let errorCount = 0;
    
    socket.on('open', function () {
      isConnected = true;
      connectionSuccess.add(1);
      
      // Send join message
      try {
        socket.send(JSON.stringify({
          destination: '/app/addUser',
          body: userId
        }));
      } catch (error) {
        errorCount++;
        messageFailures.add(1);
      }
    });
    
    socket.on('message', function (message) {
      messagesReceived++;
    });
    
    socket.on('error', function (error) {
      errorCount++;
      connectionErrors.add(1);
      console.log(`Socket error for ${userId}:`, error);
    });
    
    socket.on('close', function (code, reason) {
      console.log(`Connection closed for ${userId}: ${code} - ${reason}`);
    });
    
    // Give connection time to establish
    sleep(2);
    
    if (!isConnected) {
      connectionSuccess.add(0);
      connectionTimeouts.add(1);
      return;
    }
    
    // Stress test behavior - more aggressive messaging
    const testDuration = 20 + Math.random() * 40; // 20-60 seconds
    const endTime = Date.now() + (testDuration * 1000);
    
    while (Date.now() < endTime && errorCount < 5) {
      // Shorter intervals under stress
      sleep(0.5 + Math.random() * 2);
      
      const message = `Stress test message ${++messagesSent} from ${userId} at ${Date.now()}`;
      
      try {
        socket.send(JSON.stringify({
          destination: '/app/sendMessage',
          body: message
        }));
        
        // Occasionally send burst of messages
        if (Math.random() < 0.1) { // 10% chance
          for (let i = 0; i < 3; i++) {
            sleep(0.1);
            socket.send(JSON.stringify({
              destination: '/app/sendMessage',
              body: `Burst message ${i} from ${userId}`
            }));
            messagesSent++;
          }
        }
        
      } catch (error) {
        errorCount++;
        messageFailures.add(1);
        console.log(`Message send failed for ${userId}:`, error);
        
        // Back off if too many errors
        if (errorCount >= 3) {
          sleep(5);
        }
      }
    }
    
    // Log session summary
    console.log(`${userId} session: ${messagesSent} sent, ${messagesReceived} received, ${errorCount} errors`);
    
    // Graceful close attempt
    try {
      socket.close();
    } catch (error) {
      console.log(`Close error for ${userId}:`, error);
    }
  });
  
  // Check connection result
  const connectionSuccessful = res && res.status === 101;
  
  check(res, {
    'Stress test connection established': () => connectionSuccessful,
    'Connection latency acceptable': () => {
      const latency = Date.now() - connectionStart;
      return latency < 10000; // 10 seconds max
    },
  });
  
  if (!connectionSuccessful) {
    connectionSuccess.add(0);
    connectionErrors.add(1);
    
    if (!res) {
      connectionTimeouts.add(1);
    }
  }
  
  // Brief pause between connection attempts
  sleep(1);
}