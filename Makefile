.PHONY: up down

up:
	docker compose up --build $(if $(filter yes,$(background)),--detach --wait,)

down:
	docker compose down
