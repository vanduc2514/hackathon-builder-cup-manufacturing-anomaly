locals {
  technician_env = {
    # nginx substitutes this into proxy_pass at container start, so every /api call
    # (REST, SSE and the Gemini Live WebSocket) stays same-origin with the SPA.
    BACKEND_ORIGIN = google_cloud_run_v2_service.backend.uri
  }
}

resource "google_cloud_run_v2_service" "technician" {
  name                = var.technician_service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account = google_service_account.backend.email

    # /api/incidents/stream is a long-lived SSE consumer proxied by nginx.
    timeout                          = "3600s"
    max_instance_request_concurrency = 200
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"

    scaling {
      min_instance_count = 0
      max_instance_count = var.max_instances
    }

    containers {
      # Placeholder until scripts/deploy_cloud_run.sh rolls the nginx image in.
      image = var.bootstrap_image

      ports {
        container_port = 8080
      }

      # Static assets behind nginx: no CPU needed between requests.
      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        http_get {
          path = "/health"
          port = 8080
        }
        initial_delay_seconds = 3
        period_seconds        = 5
        failure_threshold     = 12
        timeout_seconds       = 3
      }

      liveness_probe {
        http_get {
          path = "/health"
          port = 8080
        }
        initial_delay_seconds = 8
        period_seconds        = 15
        failure_threshold     = 3
        timeout_seconds       = 5
      }

      dynamic "env" {
        for_each = local.technician_env
        content {
          name  = env.key
          value = env.value
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    time_sleep.apis_ready,
    google_project_iam_member.runtime,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "technician_public" {
  name     = google_cloud_run_v2_service.technician.name
  location = google_cloud_run_v2_service.technician.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
