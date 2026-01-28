import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Trend, Rate } from 'k6/metrics';
import http from 'k6/http';

// Enhanced metrics for load testing
const connectionErrors = new Counter('websocket_connection_errors');
const messageErrors = new Counter('websocket_message_errors');
const connectionSuccess = new Rate('websocket_connection_success_rate');
const messageLatency = new Trend('websocket_message_latency');
const activeConnections = new Trend('active_connections_reported');

export const options = {
  // Load testing - gradual ramp up to 100 concurrent connections
  stages: [
    { duration: '2m', target: 20 },   // Ramp up to 20 users
    { duration: '3m', target: 50 },   // Scale to 50 users
    { duration: '5m', target: 100 },  // Peak load at 100 users
    { duration: '3m', target: 50 },   // Scale down
    { duration: '2m', target: 0 },    // Graceful shutdown
  ],
  thresholds: {
    'websocket_connection_success_rate': ['rate>0.95'], // 95% success rate
    'websocket_connection_errors': ['count<10'],        // Max 10 connection errors
    'websocket_message_latency': ['p(95)<1000'],        // 95% of messages under 1s
    'http_req_duration': ['p(95)<500'],                 // Health endpoint under 500ms
  },
};

// Test health endpoint concurrently
export function healthCheck() {
  const healthResponse = http.get('http://localhost:8080/ws-health');
  
  check(healthResponse, {
    'Health endpoint status 200': (r) => r.status === 200,
    'Health endpoint has activeConnections': (r) => {
      try {
        const json = JSON.parse(r.body);
        if (json.activeConnections !== undefined) {
          activeConnections.add(json.activeConnections);
        }
        return json.activeConnections !== undefined;
      } catch (e) {
        return false;
      }
    },
  });
}

export default function () {
  const userId = `LoadTestUser_${__VU}_${__ITER}`;
  const url = 'ws://localhost:8080/ws';
  
  // Call health check occasionally
  if (Math.random() < 0.1) { // 10% of iterations
    healthCheck();
  }
  
  const res = ws.connect(url, { tags: { test_type: 'load_test' } }, function (socket) {
    
    let connectionEstablished = false;
    let messagesReceived = 0;
    const messagesSent = [];
    
    socket.on('open', function () {
      connectionEstablished = true;
      connectionSuccess.add(1);
      console.log(`User ${userId} connected`);
      
      // Join the chat
      socket.send(JSON.stringify({
        destination: '/app/addUser',
        body: userId
      }));
    });
    
    socket.on('message', function (message) {
      messagesReceived++;
      
      // Check if this is a response to our message (simple latency measurement)
      const messageBody = message;
      for (let i = 0; i < messagesSent.length; i++) {
        if (messageBody.includes(messagesSent[i].content)) {
          const latency = Date.now() - messagesSent[i].timestamp;
          messageLatency.add(latency);
          messagesSent.splice(i, 1); // Remove tracked message
          break;
        }
      }
    });
    
    socket.on('error', function (e) {
      connectionErrors.add(1);
      console.log(`Connection error for ${userId}:`, e);
    });
    
    socket.on('close', function () {
      console.log(`User ${userId} disconnected`);
    });
    
    // Wait for connection to be established
    sleep(1);
    
    if (!connectionEstablished) {
      connectionSuccess.add(0);
      return;
    }
    
    // Send messages at random intervals (simulating real user behavior)
    const messagingDuration = 30 + Math.random() * 60; // 30-90 seconds
    const endTime = Date.now() + (messagingDuration * 1000);
    
    let messageCount = 0;
    while (Date.now() < endTime) {
      // Random pause between messages (1-10 seconds)
      sleep(1 + Math.random() * 9);
      
      const messageContent = `Message ${++messageCount} from ${userId}`;
      const messageData = {
        content: messageContent,
        timestamp: Date.now()
      };
      
      try {
        socket.send(JSON.stringify({
          destination: '/app/sendMessage',
          body: messageContent
        }));
        
        messagesSent.push(messageData);
        
        // Clean up old messages (prevent memory leak)
        if (messagesSent.length > 10) {
          messagesSent.shift();
        }
        
      } catch (error) {
        messageErrors.add(1);
        console.log(`Message send error for ${userId}:`, error);
      }
    }
    
    console.log(`User ${userId} sent ${messageCount} messages, received ${messagesReceived}`);
  });
  
  check(res, {
    'WebSocket connected successfully': (r) => r && r.status === 101,
  });
  
  if (!res || res.status !== 101) {
    connectionSuccess.add(0);
    connectionErrors.add(1);
  }
}